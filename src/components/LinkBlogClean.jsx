import { useState, useEffect, useCallback, useMemo, useRef, useDeferredValue } from 'react';
import {
  Search,
  Plus,
  X,
  ExternalLink,
  Pin,
  Edit2,
  Trash2,
  Download,
  Upload,
  Copy,
  Check,
  AlertTriangle
} from 'lucide-react';
import { suggestTagsFromUrl } from '../utils/tagSuggestions';
import { formatLinkDate } from '../utils/formatDate';
import DigestPanel from './DigestPanel';
import DigestView from './DigestView';
import VirtualLinkList from './VirtualLinkList';

const ADMIN_USER = import.meta.env.VITE_ADMIN_PASSWORD || 'YourNewPassword';
const STORAGE_KEY = 'linkBlogData';
const MAX_TITLE_LENGTH = 120;

// Links render as <a href>, so only http(s) may be saved (the API enforces the same)
const isHttpUrl = (url) => /^https?:\/\//i.test((url || '').trim());

const SORT_OPTIONS = {
  DATE_DESC: 'date-desc',
  DATE_ASC: 'date-asc',
  TITLE: 'title',
};

export default function LinkBlogClean() {
  const [links, setLinks] = useState([]);
  const [newLink, setNewLink] = useState({ url: '', source: '', pullQuote: '', tags: [], tagInput: '' });
  const [isAdmin, setIsAdmin] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTags, setSelectedTags] = useState([]);
  const [sortBy] = useState(SORT_OPTIONS.DATE_DESC);
  const [editingLink, setEditingLink] = useState(null);
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickAddUrls, setQuickAddUrls] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [copiedLinkId, setCopiedLinkId] = useState(null);
  const [showAutocomplete, setShowAutocomplete] = useState(false);
  const [currentTagInput, setCurrentTagInput] = useState('');
  const [autocompleteIndex, setAutocompleteIndex] = useState(-1);
  const [isLegendExpanded, setIsLegendExpanded] = useState(false);
  const [isMinimalView, setIsMinimalView] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [dataWarning, setDataWarning] = useState(null);
  const [showDigests, setShowDigests] = useState(false);
  const [digestsData, setDigestsData] = useState(null);

  const searchRef = useRef(null);
  const autoBackupRef = useRef(null);
  const quickPasteRef = useRef(null);
  const linkRefs = useRef({});
  const tagInputRef = useRef(null);

  // React 18 performance: defer expensive filter/sort operations
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const deferredSelectedTags = useDeferredValue(selectedTags);
  const isSearchPending = searchTerm !== deferredSearchTerm;

  // Load links from storage
  const loadLinks = useCallback(async () => {
    // Self-contained single-file build: links are inlined on the page,
    // so skip the network fetch entirely (it would fail under file://).
    if (typeof window !== 'undefined' && window.__LINKS_DATA__) {
      setLinks(window.__LINKS_DATA__.links || []);
      return;
    }

    // Helper to safely access localStorage (may be blocked by privacy settings)
    const safeLocalStorage = {
      getItem: (key) => {
        try { return localStorage.getItem(key); } catch { return null; }
      },
      setItem: (key, value) => {
        try { localStorage.setItem(key, value); } catch { /* ignored */ }
      }
    };

    try {
      console.log('Loading links from storage...');
      // Try to load from JSON first
      const response = await fetch('/data/links.json?t=' + Date.now());
      if (response.ok) {
        const jsonData = await response.json();
        console.log('Loaded JSON data:', jsonData);

        // Also check localStorage (may fail in some browsers)
        // Corrupt localStorage must not discard the valid server JSON
        const stored = safeLocalStorage.getItem(STORAGE_KEY);
        let localData = null;
        if (stored) {
          try {
            localData = JSON.parse(stored);
          } catch {
            console.warn('Ignoring unparseable localStorage data');
          }
        }

        // Use the most recent data with version check warning
        if (localData && localData.lastUpdated && jsonData.lastUpdated) {
          const jsonTime = new Date(jsonData.lastUpdated).getTime();
          const localTime = new Date(localData.lastUpdated).getTime();
          const localCount = localData.links?.length || 0;
          const jsonCount = jsonData.links?.length || 0;

          // Key insight: after git pull, JSON has the authoritative data
          // Priority: more links wins, then newer timestamp

          if (jsonCount > localCount) {
            // JSON has more links (e.g., after git pull) - use JSON, sync to localStorage
            console.log(`Syncing from JSON: ${jsonCount} links (vs ${localCount} in browser)`);
            setLinks(jsonData.links || []);
            safeLocalStorage.setItem(STORAGE_KEY, JSON.stringify(jsonData));
            setDataWarning({
              message: `Synced ${jsonCount - localCount} new links from server.`,
              localCount,
              jsonCount,
              synced: true
            });
          } else if (localCount > jsonCount) {
            // localStorage has more links - warn user to save
            setLinks(localData.links || []);
            setDataWarning({
              message: `Browser has ${localCount - jsonCount} more links than server. Save to sync.`,
              localCount,
              jsonCount,
              localTime: new Date(localData.lastUpdated).toLocaleString(),
              jsonTime: new Date(jsonData.lastUpdated).toLocaleString()
            });
          } else {
            // Same count - use newer timestamp
            if (localTime > jsonTime) {
              setLinks(localData.links || []);
            } else {
              setLinks(jsonData.links || []);
              safeLocalStorage.setItem(STORAGE_KEY, JSON.stringify(jsonData));
            }
          }
        } else {
          // No localStorage data or missing timestamps - just use JSON
          setLinks(jsonData.links || []);
          safeLocalStorage.setItem(STORAGE_KEY, JSON.stringify(jsonData));
        }
        return;
      }
    } catch (error) {
      console.warn('Could not load from JSON, falling back to localStorage:', error);
    }

    // Fallback to localStorage
    const stored = safeLocalStorage.getItem(STORAGE_KEY);
    if (stored) {
      try {
        const data = JSON.parse(stored);
        setLinks(data.links || []);
      } catch {
        console.warn('Could not parse localStorage data');
      }
    }
  }, []);

  // Save to file
  const saveToFile = useCallback(async (updatedLinks) => {
    const data = {
      links: updatedLinks,
      lastUpdated: new Date().toISOString()
    };

    // Save to localStorage first (may fail in privacy modes)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      console.warn('localStorage not available');
    }

    // Then try to save to file
    // Hosts where the admin edits against the local API (dev servers, and
    // newsfeeds.net with ?admin= while `npm run api` runs). Failures there get
    // the red banner; any other host (previews, mirrors) only logs. Every
    // caller is admin-gated, so visitors never reach this.
    const expectsLocalApi = ['localhost', '127.0.0.1', 'newsfeeds.net'].some(h => window.location.hostname.includes(h));

    try {
      const response = await fetch('http://127.0.0.1:3001/api/save-links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });

      if (!response.ok) {
        throw new Error('Failed to save to server');
      }

      // Success - clear any errors and warnings
      setSaveError(null);
      setDataWarning(null);
      console.log(`✅ Saved ${updatedLinks.length} links to server`);
      return true;
    } catch (error) {
      console.error('Could not save to server:', error);

      if (!expectsLocalApi) {
        console.log('✓ Changes saved to browser localStorage (server sync not available on static hosting)');
      } else {
        // Show persistent error banner instead of alert
        setSaveError({
          message: `Save failed! ${updatedLinks.length} links saved to browser only.`,
          details: 'API server not responding. Start it with: npm run dev:save',
          timestamp: new Date().toLocaleTimeString()
        });
      }
      return false;
    }
  }, []);

  const API_BASE = import.meta.env.DEV ? 'http://127.0.0.1:3001' : '';

  const loadDigests = useCallback(async () => {
    // Self-contained single-file build: digests are inlined on the page.
    if (typeof window !== 'undefined' && window.__DIGESTS_DATA__) {
      setDigestsData(window.__DIGESTS_DATA__);
      return;
    }

    try {
      const response = import.meta.env.DEV
        ? await fetch(`${API_BASE}/api/digests`)
        : await fetch('/data/digests.json?' + Date.now());
      if (response.ok) {
        const data = await response.json();
        setDigestsData(data);
      }
    } catch (error) {
      console.error('Error loading digests:', error);
    }
  }, [API_BASE]);

  // Auto-backup to localStorage backup key (overwrites each time)
  const performAutoBackup = useCallback(() => {
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      if (data) {
        const backupData = {
          ...JSON.parse(data),
          backupTimestamp: new Date().toISOString()
        };
        localStorage.setItem(`${STORAGE_KEY}_backup`, JSON.stringify(backupData));
        console.log(`🔄 Auto-backup: ${backupData.links?.length || 0} links backed up at ${new Date().toLocaleTimeString()}`);
      }
    } catch {
      // localStorage not available in this browser/mode
    }
  }, []);

  // Set up auto-backup interval (every 5 minutes)
  useEffect(() => {
    // Only admins edit links, so only they need the backup. (The old hostname
    // check counted newsfeeds.net as a dev host, so it ran for every visitor.)
    if (!isAdmin) return;

    // Initial backup after 30 seconds
    const initialBackup = setTimeout(() => {
      performAutoBackup();
    }, 30000);

    // Then every 5 minutes
    autoBackupRef.current = setInterval(() => {
      performAutoBackup();
    }, 5 * 60 * 1000);

    return () => {
      clearTimeout(initialBackup);
      if (autoBackupRef.current) {
        clearInterval(autoBackupRef.current);
      }
    };
  }, [isAdmin, performAutoBackup]);

  // Initialize
  // Load initial data and URL parameters
  useEffect(() => {
    // loadLinks() is the standard "fetch data on mount" pattern; its
    // self-contained-build fast path (window.__LINKS_DATA__) calls setLinks
    // synchronously before any await, which this rule flags. Restructuring to
    // a data-fetching library is out of scope here and would change behavior
    // on a production page — intentionally left as-is.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadLinks();
    const urlParams = new URLSearchParams(window.location.search);
    const adminParam = urlParams.get('admin');
    // Clean the admin parameter - remove any trailing special characters or whitespace
    const cleanAdmin = adminParam ? adminParam.replace(/[?&#\s]+$/, '') : '';
    setIsAdmin(cleanAdmin === ADMIN_USER);

    // Load tag filters from URL
    const tagParam = urlParams.get('tag');
    if (tagParam) {
      setSelectedTags([tagParam]);
    }

    // Load search from URL. The SearchAction in index.html advertises
    // /?search={search_term_string} to Google, so the param has to actually work.
    const searchParam = urlParams.get('search');
    if (searchParam) {
      setSearchTerm(searchParam);
      setSearchExpanded(true);
    }
  }, [loadLinks]);

  // Update URL when tags or search change
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);

    // Preserve admin parameter
    const adminParam = urlParams.get('admin');
    const newParams = new URLSearchParams();
    if (adminParam) {
      newParams.set('admin', adminParam);
    }

    // Add tag parameter if tags are selected
    if (selectedTags.length === 1) {
      newParams.set('tag', selectedTags[0]);
    }

    // Keyed off the deferred value, not searchTerm, so typing doesn't write
    // to history on every keystroke.
    if (deferredSearchTerm.trim()) {
      newParams.set('search', deferredSearchTerm.trim());
    }

    // Update URL without reload
    const newUrl = newParams.toString() ? `?${newParams.toString()}` : window.location.pathname;
    window.history.replaceState({}, '', newUrl);
  }, [selectedTags, deferredSearchTerm]);

  // Load digests when panel is opened
  useEffect(() => {
    if (showDigests && !digestsData) {
      // Same fast-path setState-before-await pattern as loadLinks() above
      // (window.__DIGESTS_DATA__ self-contained build); intentionally left as-is.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      loadDigests();
    }
  }, [showDigests, digestsData, loadDigests]);

  // Fetch URL metadata
  const fetchUrlMetadata = async (url) => {
    try {
      const response = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(url)}`);
      if (!response.ok) throw new Error('Failed to fetch metadata');
      const data = await response.json();

      if (data.status === 'success' && data.data) {
        return {
          title: data.data.title || '',
          description: data.data.description || '',
          image: data.data.image?.url || '',
          favicon: data.data.logo?.url || ''
        };
      }
    } catch (error) {
      console.error('Error fetching metadata:', error);
    }

    // Fallback - wrap in try-catch for invalid URLs
    try {
      const domain = new URL(url).hostname.replace('www.', '');
      return { title: domain, description: '', image: '', favicon: '' };
    } catch (urlError) {
      console.error('Invalid URL:', url, urlError);
      return { title: url, description: '', image: '', favicon: '' };
    }
  };

  // Add link
  const addLink = async () => {
    if (!newLink.url || !newLink.source) return;
    if (!isHttpUrl(newLink.url)) {
      alert('URL must start with http:// or https://');
      return;
    }

    if (newLink.source.length > MAX_TITLE_LENGTH) {
      alert(`Title must be less than ${MAX_TITLE_LENGTH} characters`);
      return;
    }

    setIsSaving(true);

    // Use tags array directly (from chip system), plus any pending input
    const pendingTag = currentTagInput.trim().toLowerCase();
    const finalTags = pendingTag && !newLink.tags?.includes(pendingTag)
      ? [...(newLink.tags || []), pendingTag]
      : (newLink.tags || []);

    // Build clean link object - exclude UI-only fields like tagInput
    const link = {
      id: Date.now(),
      url: newLink.url,
      source: newLink.source.trim(),
      pullQuote: newLink.pullQuote || '',
      tags: finalTags,
      isPinned: newLink.isPinned || false,
      timestamp: new Date().toISOString(),
      visits: 0
    };

    const updatedLinks = [...links, link];
    setLinks(updatedLinks);  // Update UI immediately

    try {
      await saveToFile(updatedLinks);
      setNewLink({ url: '', source: '', pullQuote: '', tags: [], tagInput: '', isPinned: false });
      setCurrentTagInput('');
      if (editingLink) {
        setEditingLink(null);
      }
    } catch (error) {
      console.error('Failed to add link:', error);
    } finally {
      setIsSaving(false);
    }
  };

  // Update link
  const updateLink = async () => {
    if (!editingLink || !isAdmin) return;
    if (!isHttpUrl(newLink.url)) {
      alert('URL must start with http:// or https://');
      return;
    }

    setIsSaving(true);

    // Use tags array directly (from chip system), plus any pending input
    const pendingTag = currentTagInput.trim().toLowerCase();
    const finalTags = pendingTag && !newLink.tags?.includes(pendingTag)
      ? [...(newLink.tags || []), pendingTag]
      : (newLink.tags || []);

    // Build clean updated link object - exclude UI-only fields like tagInput
    const updatedLinkData = {
      id: editingLink.id,
      url: newLink.url,
      source: newLink.source.trim(),
      pullQuote: newLink.pullQuote || '',
      tags: finalTags,
      isPinned: newLink.isPinned || false,
      timestamp: editingLink.timestamp,
      visits: editingLink.visits || 0
    };

    const updatedLinks = links.map(link =>
      link.id === editingLink.id ? updatedLinkData : link
    );
    setLinks(updatedLinks);  // Update UI immediately

    try {
      await saveToFile(updatedLinks);
      setEditingLink(null);
      setNewLink({ url: '', source: '', pullQuote: '', tags: [], tagInput: '', isPinned: false });
      setCurrentTagInput('');
    } catch (error) {
      console.error('Failed to update link:', error);
    } finally {
      setIsSaving(false);
    }
  };

  // Edit link
  const editLink = useCallback((link) => {
    if (!isAdmin) return;
    setEditingLink(link);
    setNewLink({ ...link, pullQuote: link.pullQuote || '', tags: link.tags || [], tagInput: '' });
    setCurrentTagInput('');
    setShowQuickAdd(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [isAdmin]);

  // Delete link
  const deleteLink = async (id) => {
    if (!confirm('Delete this link?')) return;
    const updatedLinks = links.filter(l => l.id !== id);
    setLinks(updatedLinks);
    await saveToFile(updatedLinks);
  };

  // Toggle pin
  const togglePin = async (id) => {
    const updatedLinks = links.map(link =>
      link.id === id ? { ...link, isPinned: !link.isPinned } : link
    );
    setLinks(updatedLinks);
    await saveToFile(updatedLinks);
  };

  // Export links
  const exportLinks = () => {
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').split('T');
      const dateStr = timestamp[0];
      const timeStr = timestamp[1].split('-').slice(0, 2).join('-');

      const dataStr = JSON.stringify({
        links,
        lastUpdated: new Date().toISOString(),
        exportedAt: new Date().toISOString(),
        totalLinks: links.length
      }, null, 2);

      const dataBlob = new Blob([dataStr], { type: 'application/json' });
      const url = URL.createObjectURL(dataBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `link-blog-export-${dateStr}-${timeStr}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      console.log(`✅ Exported ${links.length} links`);
    } catch (error) {
      console.error('❌ Export failed:', error);
      alert('Export failed. Please try again or check the console for details.');
    }
  };

  // Import links
  const importLinks = (event) => {
    const file = event.target.files[0];
    if (!file) return;

    console.log('📥 Starting import of', file.name);

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const importedData = JSON.parse(e.target.result);

        if (!importedData.links || !Array.isArray(importedData.links)) {
          throw new Error('Invalid file format. Expected JSON with "links" array.');
        }

        console.log(`📊 File contains ${importedData.links.length} links`);

        const existingUrls = new Set(links.map(link => link.url));

        const validNewLinks = importedData.links.filter(link => {
          if (!link.url || !link.source) return false;
          return !existingUrls.has(link.url);
        }).map(link => ({
          ...link,
          id: link.id || Date.now() + Math.random(),
          timestamp: link.timestamp || new Date().toISOString(),
          visits: link.visits || 0,
          tags: Array.isArray(link.tags) ? link.tags : [],
          isPinned: Boolean(link.isPinned)
        }));

        const duplicates = importedData.links.length - validNewLinks.length;
        const message = validNewLinks.length > 0
          ? `Import ${validNewLinks.length} new links?${duplicates > 0 ? ` (${duplicates} duplicates will be skipped)` : ''}`
          : `No new links to import (${duplicates} duplicates found)`;

        if (validNewLinks.length === 0) {
          alert(message);
          console.log('ℹ️', message);
          return;
        }

        const confirmImport = window.confirm(message);
        if (confirmImport) {
          const mergedLinks = [...links, ...validNewLinks];

          setLinks(mergedLinks);
          // saveToFile never throws: it reports failure via its return value
          // and shows the save-error banner itself.
          if (await saveToFile(mergedLinks)) {
            const successMsg = `Successfully imported ${validNewLinks.length} links!`;
            console.log(successMsg);
            alert(successMsg);
          } else {
            setSaveError({
              message: `Imported ${validNewLinks.length} links to the browser, but the server save failed.`,
              details: 'API server not responding. Start it with: npm run dev:save',
              timestamp: new Date().toLocaleTimeString()
            });
          }
        }

      } catch (error) {
        console.error('❌ Import failed:', error);
        alert(`Import failed: ${error.message}`);
      }
    };

    reader.onerror = () => {
      console.error('❌ File reading failed');
      alert('Failed to read the file. Please try again.');
    };

    reader.readAsText(file);
    event.target.value = '';
  };

  // Process multiple URLs
  const processUrlsFromPaste = useCallback(async (urls) => {
    const urlList = urls.split('\n').map(url => url.trim()).filter(url => url);
    const processed = [];

    for (const url of urlList) {
      const metadata = await fetchUrlMetadata(url);
      const suggestedTags = suggestTagsFromUrl(url, metadata.title, metadata.description);

      processed.push({
        url,
        source: (metadata.title || url).slice(0, MAX_TITLE_LENGTH),
        pullQuote: '',
        tags: suggestedTags.slice(0, 5),
        metadata
      });
    }

    return processed;
  }, []);

  // Add quick links
  const addQuickLinks = async () => {
    if (!quickAddUrls.trim()) return;

    setIsLoading(true);
    try {
      const linksToAdd = await processUrlsFromPaste(quickAddUrls);

      const newLinks = linksToAdd.map(link => ({
        id: Date.now() + Math.random(),
        url: link.url,
        source: link.source,
        pullQuote: link.pullQuote || '',
        tags: link.tags,
        timestamp: new Date().toISOString(),
        visits: 0
      }));

      const updatedLinks = [...newLinks, ...links];
      setLinks(updatedLinks);
      await saveToFile(updatedLinks);

      setQuickAddUrls('');
      setShowQuickAdd(false);
    } catch (error) {
      console.error('Failed to add links:', error);
      alert('Failed to add some links');
    } finally {
      setIsLoading(false);
    }
  };

  // Copy link
  const copyLink = async (link) => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopiedLinkId(link.id);
      setTimeout(() => setCopiedLinkId(null), 2000);
    } catch (error) {
      console.error('Failed to copy:', error);
    }
  };

  // Get all unique tags
  const allTags = useMemo(() => {
    const tagCounts = {};
    links.forEach(link => {
      (link.tags || []).forEach(tag => {
        tagCounts[tag] = (tagCounts[tag] || 0) + 1;
      });
    });
    return Object.entries(tagCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([tag, count]) => ({ tag, count }));
  }, [links]);

  // Filtered autocomplete tags
  const filteredAutocompleteTags = useMemo(() => {
    if (!currentTagInput.trim()) return [];

    const searchTerm = currentTagInput.trim().toLowerCase();
    const existingTags = (newLink.tags || []).map(t => t.toLowerCase());

    return allTags
      .filter(({ tag }) =>
        tag.toLowerCase().startsWith(searchTerm) &&
        !existingTags.includes(tag.toLowerCase())
      )
      .slice(0, 8);
  }, [currentTagInput, allTags, newLink.tags]);

  // Filter and sort links - uses deferred values for non-blocking UI
  const filteredAndSortedLinks = useMemo(() => {
    let filtered = links;

    // Search filter (uses deferred value for smoother typing)
    if (deferredSearchTerm) {
      const term = deferredSearchTerm.toLowerCase();
      filtered = filtered.filter(link =>
        link.source.toLowerCase().includes(term) ||
        link.url.toLowerCase().includes(term) ||
        (link.pullQuote && link.pullQuote.toLowerCase().includes(term)) ||
        (link.tags && link.tags.some(tag => tag.toLowerCase().includes(term)))
      );
    }

    // Tag filter (uses deferred value)
    if (deferredSelectedTags.length > 0) {
      filtered = filtered.filter(link =>
        link.tags && deferredSelectedTags.every(tag => link.tags.includes(tag))
      );
    }

    // Sort
    return [...filtered].sort((a, b) => {
      if (Boolean(a.isPinned) !== Boolean(b.isPinned)) return b.isPinned ? 1 : -1;

      switch (sortBy) {
        case SORT_OPTIONS.DATE_ASC:
          return new Date(a.timestamp || 0) - new Date(b.timestamp || 0);
        case SORT_OPTIONS.TITLE:
          return a.source.localeCompare(b.source);
        case SORT_OPTIONS.DATE_DESC:
        default:
          return new Date(b.timestamp || 0) - new Date(a.timestamp || 0);
      }
    });
  }, [links, deferredSearchTerm, deferredSelectedTags, sortBy]);

  return (
    <div className="min-h-screen bg-neutral-50">
      {/* Save Error Banner */}
      {saveError && (
        <div className="sticky top-0 z-50 bg-red-600 text-white px-4 py-3 shadow-lg" role="alert">
          <div className="container-width flex items-center justify-between">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <div>
                <p className="font-medium">{saveError.message}</p>
                <p className="text-sm text-white">{saveError.details}</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs text-red-200">{saveError.timestamp}</span>
              <button
                onClick={() => setSaveError(null)}
                className="p-1 hover:bg-red-700 rounded-sm"
                title="Dismiss"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Data Warning Banner */}
      {isAdmin && dataWarning && (
        <div className="sticky top-0 z-50 bg-amber-500 text-amber-950 px-4 py-3 shadow-lg" role="alert">
          <div className="container-width flex items-center justify-between">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 flex-shrink-0" />
              <p className="font-medium">{dataWarning.message}</p>
            </div>
            <div className="flex items-center gap-2">
              {!dataWarning.synced && (
                <button
                  onClick={() => {
                    saveToFile(links);
                  }}
                  className="px-3 py-1 bg-amber-700 text-white rounded-sm text-sm font-medium hover:bg-amber-800"
                >
                  Sync Now
                </button>
              )}
              <button
                onClick={() => setDataWarning(null)}
                className="p-1 hover:bg-amber-600 rounded-sm"
                title="Dismiss"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header - Redesigned with max-height 120px */}
      {(!isMinimalView || isAdmin) && (
        <header className="sticky top-0 z-20 bg-white" style={{ maxHeight: '120px' }}>
          {/* Top Utility Bar */}
          <div className="bg-neutral-100 border-b border-neutral-200">
            <div className="container-width flex justify-between items-center py-1">
              <span className="text-[11px] text-neutral-600 uppercase tracking-wide">Est. 1994</span>
              <time
                className="text-[11px] text-neutral-600 uppercase tracking-wide"
                dateTime={new Date().toISOString()}
              >
                {new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
              </time>
            </div>
          </div>

          {/* Main Branding Row */}
          <div className="container-width py-2">
            <div className="flex flex-col items-center justify-center">
              {/* Title with inline logo */}
              <h1 className="flex items-center gap-2">
                <a
                  href="https://mediaeater.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:opacity-80 transition-opacity"
                  title="mediaeater.com"
                >
                  <img
                    src="/mediaeater.png"
                    alt="mediaeater"
                    width="32"
                    height="32"
                    loading="eager"
                    decoding="async"
                    className="h-7 w-7 md:h-8 md:w-8 object-contain"
                  />
                </a>
                <a
                  href="/"
                  className="text-xl md:text-2xl font-medium text-neutral-900 hover:text-neutral-600 transition-colors"
                >
                  newsfeeds.net
                </a>
              </h1>

              {/* Tagline - always below title */}
              <div
                className="text-[10px] md:text-[11px] uppercase text-amber-700 mt-0.5"
                style={{ letterSpacing: '0.2em' }}
              >
                Human Edited & Curated
              </div>
            </div>
          </div>

          {/* Navigation Bar */}
          <nav className="border-t border-neutral-200">
            <div className="container-width">
              {/* Desktop Navigation */}
              <ul className="hidden md:flex items-center justify-center py-2 text-sm text-neutral-600">
                <li>
                  <button
                    onClick={() => setIsMinimalView(!isMinimalView)}
                    className="px-3 hover:text-neutral-900 hover:underline underline-offset-4 transition-colors"
                    title={isMinimalView ? 'Show full view' : 'Show minimal view'}
                    aria-label={isMinimalView ? 'Show full view' : 'Show minimal view'}
                  >
                    {filteredAndSortedLinks.length}:{links.length}
                  </button>
                </li>
                <li>
                  <button
                    onClick={() => setIsLegendExpanded(!isLegendExpanded)}
                    className="px-3 hover:text-neutral-900 hover:underline underline-offset-4 transition-colors"
                    title="Toggle legend"
                  >
                    Legend
                  </button>
                </li>
                <li>
                  <a
                    href="/feed.atom"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 hover:text-neutral-900 hover:underline underline-offset-4 transition-colors"
                  >
                    Atom
                  </a>
                </li>
                <li>
                  <button
                    onClick={() => setShowDigests(prev => !prev)}
                    className={`px-3 hover:text-neutral-900 hover:underline underline-offset-4 transition-colors ${showDigests ? 'text-neutral-900 font-medium' : ''}`}
                  >
                    Digests
                  </button>
                </li>
                <li>
                  <a
                    href="https://ghuneim.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 hover:text-neutral-900 hover:underline underline-offset-4 transition-colors"
                  >
                    mediaeater.inc
                  </a>
                </li>
                <li>
                  {searchExpanded ? (
                    <input
                      ref={searchRef}
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      onBlur={() => {
                        if (!searchTerm) {
                          setTimeout(() => setSearchExpanded(false), 150);
                        }
                      }}
                      placeholder="Search..."
                      className={`w-32 px-2 py-1 text-sm border border-neutral-300 rounded-sm focus:outline-hidden focus:border-neutral-500 ${isSearchPending ? 'opacity-70' : ''}`}
                      aria-label="Search links"
                      autoFocus
                    />
                  ) : (
                    <button
                      onClick={() => setSearchExpanded(true)}
                      className="px-3 flex items-center gap-1.5 hover:text-neutral-900 hover:underline underline-offset-4 transition-colors"
                      aria-label="Open search"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Search</span>
                    </button>
                  )}
                </li>
              </ul>

              {/* Mobile Navigation - Horizontal scroll */}
              <div className="md:hidden overflow-x-auto scrollbar-hide">
                <ul className="flex items-center py-2 text-sm text-neutral-600 whitespace-nowrap">
                  <li>
                    <button
                      onClick={() => setIsMinimalView(!isMinimalView)}
                      className="px-3 hover:text-neutral-900 transition-colors"
                      title={isMinimalView ? 'Show full view' : 'Show minimal view'}
                      aria-label={isMinimalView ? 'Show full view' : 'Show minimal view'}
                    >
                      {filteredAndSortedLinks.length}:{links.length}
                    </button>
                  </li>
                  <li>
                    <button
                      onClick={() => setIsLegendExpanded(!isLegendExpanded)}
                      className="px-3 hover:text-neutral-900 transition-colors"
                    >
                      Legend
                    </button>
                  </li>
                  <li>
                    <a href="/feed.atom" target="_blank" rel="noopener noreferrer" className="px-3 hover:text-neutral-900 transition-colors">
                      Atom
                    </a>
                  </li>
                  <li>
                    <button
                      onClick={() => setShowDigests(prev => !prev)}
                      className={`px-3 hover:text-neutral-900 transition-colors ${showDigests ? 'font-medium' : ''}`}
                    >
                      Digests
                    </button>
                  </li>
                  <li>
                    <a href="https://ghuneim.com" target="_blank" rel="noopener noreferrer" className="px-3 hover:text-neutral-900 transition-colors">
                      mediaeater.inc
                    </a>
                  </li>
                  <li>
                    <button
                      onClick={() => setSearchExpanded(true)}
                      className="px-3 flex items-center gap-1.5 hover:text-neutral-900 transition-colors"
                    >
                      <Search className="w-3.5 h-3.5" />
                      <span>Search</span>
                    </button>
                  </li>
                </ul>
              </div>

              {/* Mobile Search Expanded */}
              {searchExpanded && (
                <div className="md:hidden pb-2">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-neutral-400" />
                    <input
                      ref={searchRef}
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      onBlur={() => {
                        if (!searchTerm) {
                          setTimeout(() => setSearchExpanded(false), 150);
                        }
                      }}
                      placeholder="Search links..."
                      className="w-full pl-10 pr-4 py-2 text-sm border border-neutral-300 rounded-sm focus:outline-hidden focus:border-neutral-500"
                      aria-label="Search links"
                      autoFocus
                    />
                  </div>
                </div>
              )}
            </div>
          </nav>

          {/* Single-pixel divider to content */}
          <div className="border-b border-neutral-300"></div>
        </header>
      )}

      {/* Admin Panel - Always visible for admins */}
      {isAdmin && (
        <div className="bg-white border-b border-neutral-200">
          <div className="container-width py-6">
            {/* Tab buttons */}
            <div className="flex flex-wrap gap-2 mb-4">
              <button
                onClick={() => setShowQuickAdd(false)}
                className={`btn btn-sm ${!showQuickAdd ? 'btn-primary' : 'btn-ghost'}`}
              >
                {editingLink ? <Edit2 className="w-4 h-4 mr-2" /> : <Plus className="w-4 h-4 mr-2" />}
                {editingLink ? 'Edit Link' : 'Add Single Link'}
              </button>
              <button
                onClick={() => {
                  setShowQuickAdd(true);
                  setEditingLink(null);
                }}
                className={`btn btn-sm ${showQuickAdd ? 'btn-primary' : 'btn-ghost'}`}
              >
                <Upload className="w-4 h-4 mr-2" />
                Bulk Add URLs
              </button>

              <button
                onClick={exportLinks}
                className="btn btn-sm btn-outline"
                title={`Export all ${links.length} links to JSON file`}
              >
                <Download className="w-4 h-4 mr-2" />
                Export ({links.length})
              </button>

              <label className="btn btn-sm btn-outline cursor-pointer focus-within:ring-2 focus-within:ring-neutral-500 focus-within:ring-offset-2">
                <Upload className="w-4 h-4 mr-2" />
                Import
                <input
                  type="file"
                  accept=".json"
                  onChange={importLinks}
                  className="sr-only"
                  title="Import links from JSON file"
                />
              </label>

              <DigestPanel />
            </div>

            {/* Single Link Form */}
            {!showQuickAdd && (
              <div className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <label htmlFor="link-url" className="block text-sm font-medium mb-1">URL</label>
                    <input
                      id="link-url"
                      type="url"
                      placeholder="https://example.com"
                      value={newLink.url}
                      onChange={(e) => setNewLink({ ...newLink, url: e.target.value })}
                      className="input w-full"
                    />
                  </div>

                  <div>
                    <label htmlFor="link-title" className="block text-sm font-medium mb-1">
                      Title ({newLink.source.length}/{MAX_TITLE_LENGTH})
                    </label>
                    <input
                      id="link-title"
                      type="text"
                      placeholder="Link title or description"
                      value={newLink.source}
                      onChange={(e) => setNewLink({ ...newLink, source: e.target.value })}
                      maxLength={MAX_TITLE_LENGTH}
                      className="input w-full"
                    />
                  </div>
                </div>

                {newLink.url && (!newLink.source || newLink.tags.length === 0) && (
                  <button
                    onClick={async () => {
                      const metadata = await fetchUrlMetadata(newLink.url);
                      const suggestedTags = suggestTagsFromUrl(newLink.url, metadata.title, metadata.description);
                      setNewLink(prev => {
                        const newTags = prev.tags.length === 0 ? suggestedTags.slice(0, 5) : prev.tags;
                        return {
                          ...prev,
                          source: prev.source || (metadata.title || newLink.url).slice(0, MAX_TITLE_LENGTH),
                          tags: newTags,
                          tagInput: newTags.join(', ')
                        };
                      });
                    }}
                    className="btn btn-sm btn-secondary"
                  >
                    <ExternalLink className="w-3 h-3 mr-1" />
                    Auto-fetch title & tags
                  </button>
                )}

                <div>
                  <label htmlFor="link-pull-quote" className="block text-sm font-medium mb-1">
                    Pull Quote (optional)
                  </label>
                  <textarea
                    id="link-pull-quote"
                    placeholder="Interesting quote or note about this link..."
                    value={newLink.pullQuote || ''}
                    onChange={(e) => setNewLink({ ...newLink, pullQuote: e.target.value })}
                    className="input w-full h-20"
                  />
                </div>

                <div className="relative">
                  <label htmlFor="link-tags" className="block text-sm font-medium mb-1">
                    Tags <span className="text-neutral-400 font-normal">(Tab to add suggestion)</span>
                  </label>

                  {/* Tag chips display */}
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {(newLink.tags || []).map((tag, index) => (
                      <span
                        key={`${tag}-${index}`}
                        className="inline-flex items-center gap-1 px-2 py-1 bg-blue-100 text-blue-800 text-sm rounded-md"
                      >
                        {tag}
                        <button
                          type="button"
                          onClick={() => {
                            const updatedTags = newLink.tags.filter((_, i) => i !== index);
                            setNewLink({
                              ...newLink,
                              tags: updatedTags,
                              tagInput: ''
                            });
                          }}
                          className="text-blue-600 hover:text-blue-900 ml-0.5"
                          aria-label={`Remove ${tag}`}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>

                  {/* Tag input */}
                  <input
                    id="link-tags"
                    ref={tagInputRef}
                    type="text"
                    placeholder={newLink.tags?.length ? "Add another tag..." : "Type to add tags..."}
                    value={currentTagInput}
                    onChange={(e) => {
                      const value = e.target.value;

                      // Check if user typed a comma - add current tag
                      if (value.endsWith(',')) {
                        const tagToAdd = value.slice(0, -1).trim().toLowerCase();
                        if (tagToAdd && !newLink.tags?.includes(tagToAdd)) {
                          setNewLink({
                            ...newLink,
                            tags: [...(newLink.tags || []), tagToAdd],
                            tagInput: ''
                          });
                        }
                        setCurrentTagInput('');
                        setShowAutocomplete(false);
                        setAutocompleteIndex(-1);
                        return;
                      }

                      setCurrentTagInput(value);
                      setShowAutocomplete(value.trim().length > 0);
                      setAutocompleteIndex(-1);
                    }}
                    onFocus={() => {
                      if (currentTagInput.trim().length > 0) {
                        setShowAutocomplete(true);
                      }
                    }}
                    onBlur={() => {
                      setTimeout(() => {
                        // Read the input and form state as they are now, not as they
                        // were at blur time: a click on Add/Update/Popular in the
                        // meantime has already reset or changed them.
                        const tagToAdd = (tagInputRef.current?.value || '').trim().toLowerCase();
                        if (tagToAdd) {
                          setNewLink(prev => prev.tags?.includes(tagToAdd) ? prev : {
                            ...prev,
                            tags: [...(prev.tags || []), tagToAdd],
                            tagInput: ''
                          });
                        }
                        setCurrentTagInput('');
                        setShowAutocomplete(false);
                      }, 200);
                    }}
                    onKeyDown={(e) => {
                      // Escape - close dropdown
                      if (e.key === 'Escape') {
                        setShowAutocomplete(false);
                        return;
                      }

                      // Tab - always accept a suggestion (or fall back to literal input)
                      if (e.key === 'Tab' && currentTagInput.trim()) {
                        e.preventDefault();
                        let tagToAdd;

                        if (showAutocomplete && filteredAutocompleteTags.length > 0) {
                          const idx = autocompleteIndex >= 0 ? autocompleteIndex : 0;
                          tagToAdd = filteredAutocompleteTags[idx]?.tag;
                        } else {
                          tagToAdd = currentTagInput.trim().toLowerCase();
                        }

                        if (tagToAdd && !newLink.tags?.includes(tagToAdd)) {
                          setNewLink({
                            ...newLink,
                            tags: [...(newLink.tags || []), tagToAdd],
                            tagInput: ''
                          });
                        }
                        setCurrentTagInput('');
                        setShowAutocomplete(false);
                        setAutocompleteIndex(-1);
                        return;
                      }

                      // Enter - create literal tag unless user explicitly arrowed into a suggestion
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        let tagToAdd;

                        if (showAutocomplete && autocompleteIndex >= 0 && filteredAutocompleteTags.length > 0) {
                          tagToAdd = filteredAutocompleteTags[autocompleteIndex]?.tag;
                        } else {
                          tagToAdd = currentTagInput.trim().toLowerCase();
                        }

                        if (tagToAdd && !newLink.tags?.includes(tagToAdd)) {
                          setNewLink({
                            ...newLink,
                            tags: [...(newLink.tags || []), tagToAdd],
                            tagInput: ''
                          });
                        }
                        setCurrentTagInput('');
                        setShowAutocomplete(false);
                        setAutocompleteIndex(-1);
                        return;
                      }

                      // Arrow down - navigate suggestions
                      if (e.key === 'ArrowDown' && showAutocomplete) {
                        e.preventDefault();
                        setAutocompleteIndex(prev =>
                          Math.min(prev + 1, filteredAutocompleteTags.length - 1)
                        );
                        return;
                      }

                      // Arrow up - navigate suggestions
                      if (e.key === 'ArrowUp' && showAutocomplete) {
                        e.preventDefault();
                        setAutocompleteIndex(prev => Math.max(prev - 1, 0));
                        return;
                      }

                      // Backspace - remove last tag if input is empty
                      if (e.key === 'Backspace' && !currentTagInput && newLink.tags?.length > 0) {
                        const updatedTags = newLink.tags.slice(0, -1);
                        setNewLink({
                          ...newLink,
                          tags: updatedTags,
                          tagInput: ''
                        });
                      }
                    }}
                    className="input w-full"
                  />

                  {/* Autocomplete dropdown */}
                  {showAutocomplete && filteredAutocompleteTags.length > 0 && (
                    <div className="absolute z-50 w-full mt-1 bg-white border-2 border-blue-500 rounded-md shadow-lg max-h-48 overflow-y-auto">
                      {filteredAutocompleteTags.map(({ tag, count }, index) => (
                        <button
                          key={tag}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            if (!newLink.tags?.includes(tag)) {
                              setNewLink({
                                ...newLink,
                                tags: [...(newLink.tags || []), tag],
                                tagInput: ''
                              });
                            }
                            setCurrentTagInput('');
                            setShowAutocomplete(false);
                            setAutocompleteIndex(-1);
                            tagInputRef.current?.focus();
                          }}
                          className={`w-full text-left px-3 py-2 text-sm transition-colors flex items-center justify-between border-b border-gray-100 last:border-b-0 ${
                            index === autocompleteIndex
                              ? 'bg-blue-100 text-blue-900'
                              : 'hover:bg-blue-50'
                          }`}
                        >
                          <span className="font-medium">{tag}</span>
                          <span className="text-xs text-gray-500 bg-gray-100 px-2 py-1 rounded-full">
                            {count}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Popular tags */}
                  {allTags.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1 items-center">
                      <span className="text-xs text-neutral-500">Popular:</span>
                      {allTags.slice(0, 10).map(({ tag }) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            if (!newLink.tags?.includes(tag)) {
                              setNewLink({
                                ...newLink,
                                tags: [...(newLink.tags || []), tag],
                                tagInput: ''
                              });
                            }
                          }}
                          disabled={newLink.tags?.includes(tag)}
                          className={`tag text-xs leading-4 ${newLink.tags?.includes(tag) ? 'opacity-40 cursor-not-allowed' : ''}`}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newLink.isPinned || false}
                      onChange={(e) => setNewLink({ ...newLink, isPinned: e.target.checked })}
                      className="rounded-sm border-neutral-300"
                    />
                    <span className="text-sm">Pin to top</span>
                  </label>

                  <div className="flex gap-2 ml-auto">
                    {editingLink && (
                      <button
                        onClick={() => {
                          setEditingLink(null);
                          setNewLink({ url: '', source: '', pullQuote: '', tags: [], tagInput: '', isPinned: false });
                        }}
                        className="btn btn-secondary"
                      >
                        Cancel
                      </button>
                    )}
                    <button
                      onClick={editingLink ? updateLink : addLink}
                      disabled={!newLink.url || !newLink.source || isSaving}
                      className="btn btn-primary"
                    >
                      {editingLink ? 'Update Link' : 'Add Link'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Bulk Add Form */}
            {showQuickAdd && (
              <div className="space-y-4">
                <div>
                  <label htmlFor="bulk-add-urls" className="block text-sm font-medium mb-2">
                    Add Multiple URLs (one per line)
                  </label>
                  <textarea
                    id="bulk-add-urls"
                    ref={quickPasteRef}
                    value={quickAddUrls}
                    onChange={(e) => setQuickAddUrls(e.target.value)}
                    placeholder="Paste URLs here..."
                    className="input w-full h-32 font-mono text-sm leading-5"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={addQuickLinks}
                    disabled={!quickAddUrls.trim() || isLoading}
                    className="btn btn-primary"
                  >
                    {isLoading ? 'Processing...' : 'Add All Links'}
                  </button>
                  <button
                    onClick={() => {
                      setShowQuickAdd(false);
                      setQuickAddUrls('');
                    }}
                    className="btn btn-secondary"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="container-width section-y">
        <div className="space-y-3">
          {/* Legend Content (expandable) */}
          {!isMinimalView && isLegendExpanded && (
            <div className="legend-box mb-6">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                <div className="legend-item">
                  <span className="font-medium text-neutral-700">Title:</span> Source/article name
                </div>
                <div className="legend-item">
                  <span className="font-medium text-neutral-700">URL:</span> Domain shown below title
                </div>
                <div className="legend-item">
                  <span className="font-medium text-neutral-700">Quote:</span> Pull quote or excerpt
                </div>
                <div className="legend-item">
                  <span className="font-medium text-neutral-700">Tags:</span> Click to filter or bookmark a topic
                </div>
                <div className="legend-item">
                  <span className="font-medium text-neutral-700">Date:</span> When link was added
                </div>
              </div>
            </div>
          )}


          {/* Digest View or Links List */}
          {showDigests ? (
            digestsData ? (
              <DigestView
                digests={digestsData.digests}
                links={links}
                selectedTags={selectedTags}
                onTagClick={(tag) => {
                  setShowDigests(false);
                  setSelectedTags(prev =>
                    prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]
                  );
                }}
              />
            ) : (
              <div className="text-center py-16">
                <p className="text-neutral-500">Loading digests...</p>
              </div>
            )
          ) : filteredAndSortedLinks.length === 0 ? (
            <div className="text-center py-16">
              <p className="text-neutral-500">No links found</p>
            </div>
          ) : (
            <VirtualLinkList
              links={filteredAndSortedLinks}
              renderItem={(link, index, showYearHeader, year) => (
                <>
                  {showYearHeader && (
                    <div className="py-4 mt-6 mb-2 border-t-2 border-neutral-300">
                      <h2 className="text-xl font-bold text-neutral-700">{year}</h2>
                    </div>
                  )}
                  <article
                    ref={(el) => linkRefs.current[index] = el}
                    className="link-card group"
                  >
                    <div className="flex gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start gap-2">
                          {link.isPinned && (
                            <Pin className="w-4 h-4 text-neutral-400 mt-1 flex-shrink-0" />
                          )}
                          <div className="flex-1 min-w-0">
                            <h3 className="font-medium text-neutral-900 truncate">
                              <a
                                href={link.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:text-primary-600 transition-colors"
                                onClick={() => {
                                  if (isAdmin) {
                                    const updatedLinks = links.map(l =>
                                      l.id === link.id ? { ...l, visits: (l.visits || 0) + 1 } : l
                                    );
                                    setLinks(updatedLinks);
                                    saveToFile(updatedLinks);
                                  }
                                }}
                              >
                                {link.source}
                              </a>
                            </h3>
                            <p className="text-sm text-neutral-500 truncate">
                              {(() => {
                                try {
                                  return new URL(link.url).hostname.replace('www.', '');
                                } catch {
                                  return link.url;
                                }
                              })()}
                            </p>
                          </div>
                        </div>
                        {link.pullQuote && (
                          <div className="mt-2 text-sm text-neutral-600 italic space-y-2">
                            {link.pullQuote.split('\n\n').map((paragraph, i) => (
                              <p key={i}>
                                {paragraph.split('\n').map((line, j, arr) => (
                                  <span key={j}>
                                    {line}
                                    {j < arr.length - 1 && <br />}
                                  </span>
                                ))}
                              </p>
                            ))}
                          </div>
                        )}
                        {link.tags && link.tags.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-1">
                            {link.tags.map((tag) => {
                              const isTagSelected = selectedTags.includes(tag);
                              return (
                                <button
                                  key={tag}
                                  onClick={() => {
                                    if (selectedTags.includes(tag)) {
                                      setSelectedTags(selectedTags.filter(t => t !== tag));
                                    } else {
                                      setSelectedTags([...selectedTags, tag]);
                                    }
                                  }}
                                  aria-pressed={isTagSelected}
                                  className={`tag ${isTagSelected ? 'tag-selected' : ''}`}
                                >
                                  {tag}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        <div className="mt-3 flex items-center gap-4 text-xs text-neutral-400">
                          <span>
                            {formatLinkDate(link.timestamp)}
                            {link.visits > 0 && ` [${link.visits}]`}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                        <button onClick={() => copyLink(link)} className="btn-ghost p-2" title="Copy link" aria-label="Copy link">
                          {copiedLinkId === link.id ? (
                            <Check className="w-4 h-4 text-success" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                        {isAdmin && (
                          <>
                            <button onClick={() => editLink(link)} className="btn-ghost p-2" title="Edit link" aria-label="Edit link">
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => togglePin(link.id)}
                              className="btn-ghost p-2"
                              title={link.isPinned ? 'Unpin link' : 'Pin link'}
                              aria-label={link.isPinned ? 'Unpin link' : 'Pin link'}
                            >
                              <Pin className={`w-4 h-4 ${link.isPinned ? 'fill-current' : ''}`} />
                            </button>
                            <button onClick={() => deleteLink(link.id)} className="btn-ghost p-2 text-error" title="Delete link" aria-label="Delete link">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </article>
                </>
              )}
            />
          )}
        </div>
      </main>

    </div>
  );
}