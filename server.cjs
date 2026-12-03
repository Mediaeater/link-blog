const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const execFileAsync = require('util').promisify(execFile);
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const activityPubRoutes = require('./routes/activitypub.cjs');
const DigestManager = require('./utils/digest-manager.cjs');

const app = express();
const digestManager = new DigestManager();
const PORT = 3001;
// Loopback only: the save/digest endpoints have no auth, so they must not be
// reachable from the local network. Set API_HOST=0.0.0.0 to opt out.
const HOST = process.env.API_HOST || '127.0.0.1';

// Root the links.json pair under an overridable directory so tests can point at
// a throwaway copy. They used to back up and restore the real files, which
// raced any parallel reader and left fixture data behind if a run died midway.
// Resolved per call, not at require time: vi.resetModules() does not
// re-evaluate this module, so a cached copy would keep the stale root.
const dataRoot = () => process.env.LINK_BLOG_DATA_ROOT || __dirname;
const publicLinksPath = () => path.join(dataRoot(), 'public', 'data', 'links.json');
const dataLinksPath = () => path.join(dataRoot(), 'data', 'links.json');

// Rate limiting - prevent abuse. Skipped under Vitest: the limiter's counter
// lives in this module, which survives vi.resetModules(), so requests from
// every test in a run would add up and start returning 429.
const skipInTests = () => Boolean(process.env.VITEST);
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per window
  message: { error: 'Too many requests, please try again later' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTests,
});

// Stricter limit for write operations
const writeLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10, // limit writes to 10 per minute
  message: { error: 'Too many save requests, please slow down' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipInTests,
});

// Input validation helper
function validateLink(link) {
  if (!link || typeof link !== 'object') return false;
  // Be lenient - just require an http(s) url. Anything else (javascript:,
  // data:) would end up in an <a href> on every page that renders links.
  return isHttpUrl(link.url);
}

function isHttpUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function fixLink(link) {
  // Leave non-objects for validateLinksPayload to reject with a 400
  if (!link || typeof link !== 'object') return link;
  // Auto-fix common issues
  if (!link.source) link.source = link.url;
  if (!link.tags) link.tags = [];
  if (!Array.isArray(link.tags)) link.tags = [];
  link.tags = link.tags.filter(t => typeof t === 'string');
  return link;
}

function validateLinksPayload(data) {
  if (!data || typeof data !== 'object') {
    return { valid: false, error: 'Invalid data format' };
  }
  if (!Array.isArray(data.links)) {
    return { valid: false, error: 'Links must be an array' };
  }
  if (data.links.length > 50000) {
    return { valid: false, error: 'Too many links (max 50000)' };
  }
  const invalidLinks = data.links.filter(link => !validateLink(link));
  if (invalidLinks.length > 0) {
    return { valid: false, error: `${invalidLinks.length} invalid links found` };
  }
  return { valid: true };
}

// CORS configuration - environment-aware
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5176',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
  'http://127.0.0.1:5176',
  'http://newsfeeds.net:5174',
  'http://newsfeeds.net:5173',
  'https://newsfeeds.net',
  process.env.SITE_URL
].filter(Boolean);

class CorsRejection extends Error {}

const apiCors = cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl)
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new CorsRejection('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST'],
  credentials: false // Disabled unless needed
});

// Enable CORS for the Vite dev server (but not for ActivityPub endpoints)
app.use((req, res, next) => {
  // Skip CORS for ActivityPub endpoints
  if (req.path.startsWith('/.well-known/') ||
      req.path.startsWith('/actor/') ||
      req.path.startsWith('/note/') ||
      req.path.startsWith('/inbox')) {
    return next();
  }

  apiCors(req, res, next);
});

// Apply rate limiting to API routes
app.use('/api/', apiLimiter);

// Reduce JSON payload limit (2MB is plenty for links)
app.use(express.json({ limit: '2mb' }));

// ActivityPub routes
app.use(activityPubRoutes);

// Overlapping saves (rapid edits, visit-count clicks) must not interleave, and
// a crash mid-write must not leave a truncated links.json.
let writeQueue = Promise.resolve();
function serializeWrite(fn) {
  const run = writeQueue.then(fn);
  writeQueue = run.catch(() => {});
  return run;
}

async function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmp, content);
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }
}

// Endpoint to save links (saves all links without auto-archiving)
app.post('/api/save-links', writeLimiter, async (req, res) => {
  try {
    const data = req.body;

    // Auto-fix links before validation
    if (data && Array.isArray(data.links)) {
      data.links = data.links.map(fixLink);
    }

    // Validate payload structure and content
    const validation = validateLinksPayload(data);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }

    // Sort links by timestamp (newest first); missing/invalid timestamps last
    const time = (l) => Date.parse(l.timestamp) || 0;
    data.links.sort((a, b) => time(b) - time(a));

    // Prepare data with metadata
    const saveData = {
      links: data.links,
      version: data.version || '1.1.0',
      lastUpdated: new Date().toISOString()
    };

    const jsonContent = JSON.stringify(saveData, null, 2);

    // Save to both locations, one save at a time, each file replaced atomically
    await serializeWrite(async () => {
      await writeFileAtomic(publicLinksPath(), jsonContent);
      await writeFileAtomic(dataLinksPath(), jsonContent);
    });

    console.log(`✅ Saved ${data.links.length} links at ${new Date().toLocaleTimeString()}`);

    res.json({
      success: true,
      message: 'Links saved successfully',
      count: data.links.length,
      lastUpdated: saveData.lastUpdated
    });
  } catch (error) {
    console.error('Error saving links:', error);
    res.status(500).json({ error: 'Failed to save links' });
  }
});

// Endpoint to get links (optional, for consistency)
app.get('/api/links', async (req, res) => {
  try {
    const content = await fs.readFile(publicLinksPath(), 'utf8');
    res.json(JSON.parse(content));
  } catch (error) {
    console.error('Error reading links:', error);
    res.status(500).json({ error: 'Failed to read links' });
  }
});

// Sync status - shows current state for debugging multi-location workflow
app.get('/api/sync-status', async (req, res) => {
  try {
    const content = await fs.readFile(publicLinksPath(), 'utf8');
    const data = JSON.parse(content);
    const currentYear = new Date().getFullYear();
    const thisYearLinks = data.links.filter(l =>
      l.timestamp && l.timestamp.startsWith(String(currentYear))
    );
    res.json({
      totalLinks: data.links.length,
      thisYearLinks: thisYearLinks.length,
      lastUpdated: data.lastUpdated,
      message: `${data.links.length} total links, ${thisYearLinks.length} from ${currentYear}`
    });
  } catch (error) {
    console.error('Error reading sync status:', error);
    res.status(500).json({ error: 'Failed to read sync status' });
  }
});

// Digest endpoints
app.get('/api/digests', async (req, res) => {
  try {
    const digestsData = await digestManager.loadDigests();
    res.json(digestsData);
  } catch (error) {
    console.error('Error reading digests:', error);
    res.status(500).json({ error: 'Failed to read digests' });
  }
});
app.get('/api/digest/status', async (req, res) => {
  try {
    const status = await digestManager.getStatus();
    res.json(status);
  } catch (error) {
    console.error('Error getting digest status:', error);
    res.status(500).json({ error: 'Failed to get digest status' });
  }
});

// Publishing mirrors `npm run digest:generate`: a themed seoTitle is required,
// and digest:sync restamps prev/next nav, the index, sitemap and digest feed.
app.post('/api/digest/generate', writeLimiter, async (req, res) => {
  try {
    const { writeup = '', markAsDigested = false, seoTitle = '' } = req.body || {};
    if (markAsDigested && !String(seoTitle).trim()) {
      return res.status(400).json({ success: false, error: 'seoTitle is required to publish a digest' });
    }
    const result = await digestManager.createDigest(
      writeup,
      markAsDigested,
      markAsDigested ? { seoTitle: String(seoTitle).trim() } : {}
    );
    if (result.success && markAsDigested) {
      try {
        await execFileAsync('npm', ['run', 'digest:sync'], { cwd: __dirname });
      } catch (error) {
        console.error('digest:sync failed after publishing:', error);
        return res.status(500).json({
          ...result,
          success: false,
          error: 'Digest saved, but digest:sync failed. Run: npm run digest:sync'
        });
      }
    }
    res.json(result);
  } catch (error) {
    console.error('Error generating digest:', error);
    res.status(500).json({ error: 'Failed to generate digest' });
  }
});

// Cache helper for feed responses
function sendWithCache(res, body, contentType, maxAge) {
  const etag = crypto.createHash('md5').update(body).digest('hex');
  res.set('Content-Type', contentType);
  res.set('Cache-Control', `public, max-age=${maxAge}`);
  res.set('ETag', `"${etag}"`);
  res.send(body);
}

// Feed endpoints serve the files `npm run feeds` builds, the same bytes the
// live site deploys. (A second in-process generator used to live here; it
// drifted from the build scripts and had stopped working.) /feed.xml and
// /atom.xml are legacy subscriber URLs for the same Atom document.
function serveBuiltFile(relPath, contentType, maxAge) {
  return async (req, res) => {
    try {
      const content = await fs.readFile(path.join(__dirname, 'public', relPath), 'utf8');
      sendWithCache(res, content, contentType, maxAge);
    } catch (error) {
      console.error(`Error serving ${relPath}:`, error);
      res.status(500).send(`Error serving ${relPath}. Run: npm run feeds`);
    }
  };
}

app.get(['/feed.atom', '/feed.xml', '/atom.xml'],
  serveBuiltFile('feed.atom', 'application/atom+xml; charset=utf-8', 3600));

// /data/feed.json is the URL index.html and the build advertise
app.get(['/feed.json', '/data/feed.json'],
  serveBuiltFile('data/feed.json', 'application/feed+json; charset=utf-8', 3600));

// Sitemap endpoint with 24h cache
app.get('/sitemap.xml', async (req, res) => {
  try {
    const sitemapPath = path.join(__dirname, 'public', 'sitemap.xml');
    const content = await fs.readFile(sitemapPath, 'utf8');
    sendWithCache(res, content, 'application/xml; charset=utf-8', 86400);
  } catch (error) {
    console.error('Error serving sitemap:', error);
    res.status(500).send('Error serving sitemap');
  }
});

// Disallowed CORS origins get a 403, not Express's default 500 stack trace
app.use((err, req, res, next) => {
  if (err instanceof CorsRejection) {
    return res.status(403).json({ error: 'Origin not allowed by CORS' });
  }
  next(err);
});

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`
🚀 Link Blog API Server running on http://${HOST}:${PORT}

   This server handles saving your links to the JSON files.
   Keep this running alongside your Vite dev server.

   API Endpoints:
   - POST /api/save-links - Save links to JSON files
   - GET  /api/links      - Get current links
   - GET  /api/digests    - Get digests data
   - POST /api/digest/generate - Generate a new digest

   Feed Endpoints:
   - GET  /feed.atom      - Atom 1.0 feed
   - GET  /feed.xml       - Atom 1.0 feed (legacy subscriber URL)
   - GET  /atom.xml       - Atom 1.0 feed (legacy subscriber URL)
   - GET  /feed.json      - JSON feed (also /data/feed.json)

   ActivityPub Endpoints:
   - GET  /.well-known/webfinger - WebFinger discovery
   - GET  /actor/mediaeater      - Actor profile
   - GET  /actor/mediaeater/outbox    - Published posts
   - GET  /actor/mediaeater/followers - Followers list
   - POST /actor/mediaeater/inbox     - Receive activities
   - GET  /note/:id              - Individual note

   🌐 Bound to ${HOST} only. Federation would need it reachable at
      https://newsfeeds.net (API_HOST=0.0.0.0 plus a reverse proxy).

    `);
  });
}

module.exports = app;
module.exports.validateLink = validateLink;
module.exports.fixLink = fixLink;
module.exports.validateLinksPayload = validateLinksPayload;