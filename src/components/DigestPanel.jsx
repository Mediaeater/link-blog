import { useState, useEffect, useCallback, useRef } from 'react';

const API_BASE = import.meta.env.DEV ? 'http://127.0.0.1:3001' : '';

export default function DigestPanel() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [generatedHtml, setGeneratedHtml] = useState('');
  const [writeup, setWriteup] = useState('');
  const [seoTitle, setSeoTitle] = useState('');
  // The preview reflects the writeup it was generated with; flag edits since
  const [previewedWriteup, setPreviewedWriteup] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(null);
  const modalRef = useRef(null);
  const previousFocusRef = useRef(null);

  const fetchStatus = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/digest/status`);
      if (response.ok) {
        const data = await response.json();
        setStatus(data);
        setError(null);
      }
    } catch (err) {
      setError('Could not fetch digest status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // fetchStatus() is a "fetch data on mount" effect; the rule flags any
    // function invoked from an effect that could call setState, even though
    // the actual setStatus/setError calls here happen after the awaited
    // fetch resolves. Restructuring to a data-fetching library is out of
    // scope — intentionally left as-is.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    if (!showModal) return;

    previousFocusRef.current = document.activeElement;
    modalRef.current?.focus();

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setShowModal(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [showModal]);

  const handlePreview = async () => {
    setGenerating(true);
    setCopied(false);
    try {
      const response = await fetch(`${API_BASE}/api/digest/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writeup, markAsDigested: false })
      });
      const data = await response.json();
      if (data.success) {
        setGeneratedHtml(data.html);
        setPreviewedWriteup(writeup);
        setShowModal(true);
      } else {
        setError(data.error || 'Failed to generate digest');
      }
    } catch (err) {
      setError('Failed to generate digest');
    } finally {
      setGenerating(false);
    }
  };

  const handlePublish = async () => {
    setGenerating(true);
    try {
      const response = await fetch(`${API_BASE}/api/digest/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ writeup, seoTitle: seoTitle.trim(), markAsDigested: true })
      });
      const data = await response.json();
      if (data.success) {
        setShowModal(false);
        setWriteup('');
        setSeoTitle('');
        setGeneratedHtml('');
        fetchStatus();
      } else {
        setError(data.error || 'Failed to publish digest');
      }
    } catch (err) {
      setError('Failed to publish digest');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(generatedHtml);
      setCopied(true);
    } catch (err) {
      const textarea = document.createElement('textarea');
      textarea.value = generatedHtml;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
    }
  };

  if (loading) return null;

  const dateRange = status?.weekStart && status?.weekEnd
    ? `${status.weekStart} to ${status.weekEnd}`
    : 'no links yet';

  return (
    <>
      <div className="flex items-center gap-2">
        <button
          onClick={handlePreview}
          disabled={generating || !status || status.undigestedCount === 0}
          className={`px-3 py-1.5 rounded-sm text-sm font-medium flex items-center gap-2 ${
            status?.undigestedCount > 0
              ? 'bg-neutral-900 hover:bg-neutral-700 text-white'
              : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
          } disabled:opacity-50 disabled:cursor-not-allowed`}
        >
          {generating ? 'Working...' : 'Digest'}
          {status && (
            <span className={`px-1.5 py-0.5 rounded-sm text-xs ${
              status.undigestedCount > 0 ? 'bg-neutral-700 text-white' : 'bg-gray-400'
            }`}>
              {status.undigestedCount}
            </span>
          )}
        </button>
      </div>

      {showModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div
            ref={modalRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="digest-modal-title"
            className="bg-white rounded-lg shadow-xl max-w-2xl w-full max-h-[80vh] flex flex-col"
          >
            <div className="p-4 border-b flex justify-between items-center">
              <h2 id="digest-modal-title" className="text-lg font-semibold">
                Publish Digest ({status?.undigestedCount} links, {dateRange})
              </h2>
              <button
                onClick={() => setShowModal(false)}
                className="text-gray-500 hover:text-gray-700"
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            <div className="p-4 flex-1 overflow-auto">
              <label htmlFor="digest-writeup" className="block text-sm font-medium mb-2">Editorial writeup (optional):</label>
              <textarea
                id="digest-writeup"
                value={writeup}
                onChange={(e) => setWriteup(e.target.value)}
                placeholder="A short paragraph about this week's links..."
                className="w-full h-24 p-2 text-sm border rounded-sm mb-4"
              />

              <label htmlFor="digest-seo-title" className="block text-sm font-medium mb-2">SEO title (required to publish):</label>
              <input
                id="digest-seo-title"
                type="text"
                value={seoTitle}
                onChange={(e) => setSeoTitle(e.target.value)}
                placeholder="Custody of the Record · Aug 2026 | newsfeeds.net"
                className="w-full p-2 text-sm border rounded-sm mb-4"
              />

              {writeup !== previewedWriteup && (
                <p className="text-sm text-amber-700 mb-2">
                  Writeup changed since this preview.{' '}
                  <button onClick={handlePreview} disabled={generating} className="underline">
                    Refresh preview
                  </button>
                </p>
              )}

              <label htmlFor="digest-html-output" className="block text-sm font-medium mb-2">HTML Output:</label>
              <textarea
                id="digest-html-output"
                readOnly
                value={generatedHtml}
                className="w-full h-32 p-2 font-mono text-sm border rounded-sm"
              />

              <h3 className="block text-sm font-medium mt-4 mb-2">Preview:</h3>
              <div
                className="p-3 border rounded-sm bg-gray-50 prose max-w-none"
                dangerouslySetInnerHTML={{ __html: generatedHtml }}
              />
            </div>

            <div className="p-4 border-t flex gap-2 justify-end">
              <button
                onClick={() => setShowModal(false)}
                className="px-4 py-2 rounded-sm border hover:bg-gray-100"
              >
                Cancel
              </button>
              <button
                onClick={handleCopy}
                className={`px-4 py-2 rounded-sm ${
                  copied
                    ? 'bg-green-700 text-white'
                    : 'border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-100'
                }`}
              >
                {copied ? 'Copied!' : 'Copy HTML'}
              </button>
              <button
                onClick={handlePublish}
                disabled={generating || !seoTitle.trim()}
                title={seoTitle.trim() ? undefined : 'Enter an SEO title first'}
                className="px-4 py-2 rounded-sm bg-neutral-900 hover:bg-neutral-700 text-white disabled:opacity-50"
              >
                {generating ? 'Publishing...' : 'Publish Digest'}
              </button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="fixed bottom-4 right-4 bg-red-700 text-white px-4 py-2 rounded-sm shadow-lg" role="alert">
          {error}
          <button onClick={() => setError(null)} className="ml-2" aria-label="Dismiss error">✕</button>
        </div>
      )}
    </>
  );
}
