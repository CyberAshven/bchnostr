import React, { useMemo, useState } from 'react';
import {
  CheckCircle2, Compass, Loader2, MapPin, Plus, RefreshCw, Send, ShieldCheck, X,
} from 'lucide-react';
import type { Event } from 'nostr-tools';
import { useAppContext } from '../hooks/useAppContext';
import { useNostrPublish } from '../hooks/useNostrPublish';
import { useNostrQuery } from '../hooks/useNostrQuery';
import { timeAgo } from '../lib/utils';
import {
  GEO_CACHE_KIND,
  GEO_CURATION_KIND,
  GEO_FOUND_KIND,
  GEO_MODIFIERS,
  GEO_SIZES,
  GEO_CACHE_TYPES,
  GEO_LOG_TYPES,
  buildFoundLogTemplate,
  buildGeocacheCommentLogTemplate,
  buildGeocacheListingTemplate,
  decodeGeohashCenter,
  encodeGeohash,
  parseCommentLog,
  parseFoundLog,
  parseGeocacheCuration,
  parseGeocacheListing,
  validateEmbeddedVerification,
  type GeocacheListing,
  type GeocacheLogType,
  type GeocacheSize,
} from '../lib/nipCC';

function shortKey(value: string): string {
  return value.length > 14 ? `${value.slice(0, 10)}…${value.slice(-4)}` : value;
}

function GeoMapLink({ cache }: { cache: GeocacheListing }) {
  const center = decodeGeohashCenter(cache.bestGeohash);
  if (!center) return null;
  return (
    <a
      href={`https://www.openstreetmap.org/?mlat=${center.latitude}&mlon=${center.longitude}#map=16/${center.latitude}/${center.longitude}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
      onClick={(e) => e.stopPropagation()}
    >
      <MapPin className="h-3 w-3" /> Open map ({cache.bestGeohash})
    </a>
  );
}

export default function GeocachesPage() {
  const { user } = useAppContext();
  const { publish } = useNostrPublish();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [geohash, setGeohash] = useState('');
  const [difficulty, setDifficulty] = useState('1');
  const [terrain, setTerrain] = useState('1');
  const [size, setSize] = useState<GeocacheSize>('small');
  const [cacheType, setCacheType] = useState('traditional');
  const [hint, setHint] = useState('');
  const [mission, setMission] = useState('');
  const [verification, setVerification] = useState('');
  const [modifiers, setModifiers] = useState<string[]>([]);
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCoord, setSelectedCoord] = useState<string | null>(null);
  const [foundText, setFoundText] = useState('');
  const [verificationJson, setVerificationJson] = useState('');
  const [logText, setLogText] = useState('');
  const [logType, setLogType] = useState<GeocacheLogType>('note');

  const { events, loading, refetch } = useNostrQuery({
    filters: [
      { kinds: [GEO_CACHE_KIND], limit: 300 },
      { kinds: [GEO_CURATION_KIND], limit: 100 },
    ],
    allRelays: true,
  });
  const caches = useMemo(
    () => events
      .filter((event) => event.kind === GEO_CACHE_KIND)
      .map((event) => parseGeocacheListing(event))
      .filter((cache): cache is GeocacheListing => Boolean(cache))
      .sort((a, b) => b.createdAt - a.createdAt),
    [events],
  );
  const curations = useMemo(
    () => events
      .filter((event) => event.kind === GEO_CURATION_KIND)
      .map((event) => parseGeocacheCuration(event))
      .filter((curation): curation is NonNullable<typeof curation> => Boolean(curation)),
    [events],
  );
  const selected = caches.find((cache) => cache.coordinate === selectedCoord) || null;

  const { events: logEvents } = useNostrQuery({
    filters: selected
      ? [
          { kinds: [GEO_FOUND_KIND], '#a': [selected.coordinate], limit: 100 },
          { kinds: [1111], '#A': [selected.coordinate], '#K': [String(GEO_CACHE_KIND)], limit: 100 },
        ]
      : [],
    enabled: Boolean(selected),
    allRelays: true,
  });

  const foundLogs = useMemo(
    () => logEvents
      .filter((event) => event.kind === GEO_FOUND_KIND)
      .map((event) => parseFoundLog(event))
      .filter((log): log is NonNullable<typeof log> => Boolean(log))
      .sort((a, b) => b.createdAt - a.createdAt),
    [logEvents],
  );
  const commentLogs = useMemo(
    () => logEvents
      .filter((event) => event.kind === 1111)
      .map((event) => parseCommentLog(event))
      .filter((log): log is NonNullable<typeof log> => Boolean(log))
      .sort((a, b) => b.createdAt - a.createdAt),
    [logEvents],
  );

  const useMyLocation = () => {
    setError(null);
    if (!navigator.geolocation) {
      setError('Geolocation is not available');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeohash(encodeGeohash(position.coords.latitude, position.coords.longitude, 9));
      },
      (geoError) => setError(`Location failed: ${geoError.message}`),
    );
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const dTag = `${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'cache'}-${Date.now()}`;
      const template = buildGeocacheListingTemplate({
        dTag,
        name,
        geohash: geohash.trim().toLowerCase(),
        difficulty: Number(difficulty),
        terrain: Number(terrain),
        size,
        cacheType,
        modifiers,
        hint,
        mission,
        verification: verification.trim() || undefined,
        description,
      });
      await publish(template);
      setName('');
      setGeohash('');
      setHint('');
      setMission('');
      setVerification('');
      setModifiers([]);
      setDescription('');
      setShowForm(false);
      refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish geocache');
    } finally {
      setSaving(false);
    }
  };

  const handleFound = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selected) return;
    setError(null);
    try {
      let verificationEvent: Event | undefined;
      if (verificationJson.trim()) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(verificationJson);
        } catch {
          throw new Error('Verification must be a signed kind 7517 event JSON');
        }
        verificationEvent = parsed as Event;
      }
      const template = buildFoundLogTemplate({
        cache: selected,
        finderPubkey: user.pubkey,
        content: foundText,
        verificationEvent,
      });
      await publish(template);
      setFoundText('');
      setVerificationJson('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish found log');
    }
  };

  const handleComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !selected) return;
    setError(null);
    try {
      const template = buildGeocacheCommentLogTemplate({
        cache: selected,
        content: logText,
        logType,
      });
      await publish(template);
      setLogText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not publish log');
    }
  };

  const latestLogAuthors = new Set([
    ...foundLogs.slice(0, 20).map((log) => log.author),
    ...commentLogs.slice(0, 20).map((log) => log.author),
  ]);

  return (
    <div>
      <div className="sticky top-0 z-10 border-b border-border bg-background/80 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <h1 className="flex items-center gap-2 text-lg font-bold">
            <Compass className="h-5 w-5 text-primary" /> Geocaches
          </h1>
          <span className="text-[10px] text-muted-foreground">NIP-CC</span>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              onClick={() => refetch()}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Refresh geocaches"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setShowForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
            >
              <Plus className="h-3.5 w-3.5" /> New cache
            </button>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-3xl space-y-4 p-4">
        {showForm && (
          <form onSubmit={handlePublish} className="space-y-3 rounded-2xl border border-border bg-card p-4">
            <p className="text-sm font-semibold">Publish geocache listing (kind 37516)</p>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Cache name"
              required
              className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <div className="flex flex-wrap gap-2">
              <input
                value={geohash}
                onChange={(e) => setGeohash(e.target.value.toLowerCase())}
                placeholder="Geohash (8+ chars, 9+ for micro)"
                required
                className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <button
                type="button"
                onClick={useMyLocation}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
              >
                <MapPin className="h-3.5 w-3.5" /> Use my location
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <label className="text-[11px] text-muted-foreground">
                Difficulty
                <select value={difficulty} onChange={(e) => setDifficulty(e.target.value)} className="mt-1 w-full rounded-lg bg-muted px-2 py-1.5 text-xs text-foreground">
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-muted-foreground">
                Terrain
                <select value={terrain} onChange={(e) => setTerrain(e.target.value)} className="mt-1 w-full rounded-lg bg-muted px-2 py-1.5 text-xs text-foreground">
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-muted-foreground">
                Size
                <select value={size} onChange={(e) => setSize(e.target.value as GeocacheSize)} className="mt-1 w-full rounded-lg bg-muted px-2 py-1.5 text-xs text-foreground">
                  {GEO_SIZES.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label className="text-[11px] text-muted-foreground">
                Type
                <select value={cacheType} onChange={(e) => setCacheType(e.target.value)} className="mt-1 w-full rounded-lg bg-muted px-2 py-1.5 text-xs text-foreground">
                  {GEO_CACHE_TYPES.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
            </div>
            <div className="flex flex-wrap gap-3">
              {GEO_MODIFIERS.map((modifier) => (
                <label key={modifier} className="inline-flex items-center gap-1.5 text-[11px]">
                  <input
                    type="checkbox"
                    checked={modifiers.includes(modifier)}
                    onChange={(e) => setModifiers((prev) => (
                      e.target.checked ? [...prev, modifier] : prev.filter((m) => m !== modifier)
                    ))}
                  />
                  {modifier}
                </label>
              ))}
            </div>
            <input
              value={hint}
              onChange={(e) => setHint(e.target.value)}
              placeholder="Optional hint"
              className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <input
              value={mission}
              onChange={(e) => setMission(e.target.value)}
              placeholder="Optional Key Quest mission"
              className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <input
              value={verification}
              onChange={(e) => setVerification(e.target.value)}
              placeholder="Optional verification pubkey (64 hex)"
              className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Cache description"
              rows={3}
              className="w-full rounded-lg bg-muted px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-primary"
            />
            {error && <p className="text-xs text-red-500">{error}</p>}
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Publish cache
            </button>
          </form>
        )}

        {curations.length > 0 && (
          <section className="rounded-2xl border border-border bg-card p-4">
            <h2 className="mb-2 text-xs font-semibold">Geocache trails</h2>
            <div className="space-y-1.5">
              {curations.map((curation) => (
                <div key={`${curation.pubkey}:${curation.dTag}`} className="rounded-lg bg-muted/40 p-2 text-xs">
                  <p className="font-semibold">{curation.title}</p>
                  {curation.description && <p className="text-muted-foreground">{curation.description}</p>}
                  <p className="mt-1 text-[10px] text-muted-foreground">
                    {curation.cacheCoordinates.length} cache(s){curation.theme ? ` · ${curation.theme}` : ''}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {caches.length === 0 ? (
          <div className="py-16 text-center text-sm text-muted-foreground">
            {loading ? 'Loading geocaches...' : 'No geocaches yet.'}
          </div>
        ) : (
          <div className="space-y-3">
            {caches.map((cache) => {
              const isOpen = selectedCoord === cache.coordinate;
              return (
                <article key={cache.coordinate} className="rounded-2xl border border-border bg-card p-4">
                  <button
                    type="button"
                    onClick={() => setSelectedCoord(isOpen ? null : cache.coordinate)}
                    className="w-full text-left"
                  >
                    <div className="flex items-start gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm font-semibold">{cache.name}</h2>
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] text-primary">
                            {cache.cacheType}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            D{cache.difficulty} / T{cache.terrain} · {cache.size}
                          </span>
                          {cache.modifiers.map((modifier) => (
                            <span key={modifier} className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-600">{modifier}</span>
                          ))}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span>{timeAgo(cache.createdAt)}</span>
                          <span className="font-mono">{shortKey(cache.pubkey)}</span>
                          <GeoMapLink cache={cache} />
                        </div>
                      </div>
                      {cache.verification && <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />}
                    </div>
                    {cache.description && <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">{cache.description}</p>}
                    {cache.hint && <p className="mt-1 text-[11px] text-muted-foreground">Hint: {cache.hint}</p>}
                    {cache.mission && <p className="mt-1 text-[11px] text-amber-600">Mission: {cache.mission}</p>}
                  </button>

                  {isOpen && (
                    <div className="mt-3 space-y-4 border-t border-border pt-3">
                      <p className="font-mono text-[10px] text-muted-foreground break-all">{cache.coordinate}</p>
                      {cache.images.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {cache.images.map((url) => (
                            <img key={url} src={url} alt="" className="h-24 w-24 rounded-lg object-cover" loading="lazy" />
                          ))}
                        </div>
                      )}

                      <div className="space-y-2">
                        <h3 className="text-xs font-semibold">Found logs ({foundLogs.length})</h3>
                        {foundLogs.length === 0 && <p className="text-[11px] text-muted-foreground">No found logs yet.</p>}
                        {foundLogs.map((log) => (
                          <div key={log.id} className="rounded-lg bg-muted/40 p-2 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-[10px] text-muted-foreground">{shortKey(log.author)}</span>
                              {log.verified && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-600">
                                  <CheckCircle2 className="h-3 w-3" /> verified
                                </span>
                              )}
                              <span className="text-[10px] text-muted-foreground">{timeAgo(log.createdAt)}</span>
                            </div>
                            {log.content && <p className="mt-1 whitespace-pre-wrap break-words">{log.content}</p>}
                          </div>
                        ))}
                        {foundLogs.some((log) => log.verified) && cache.modifiers.includes('first-to-find') && (
                          <p className="text-[10px] text-amber-600">first-to-find winner: {shortKey([...foundLogs].filter((log) => log.verified).sort((a, b) => a.createdAt - b.createdAt)[0]?.author || '')}</p>
                        )}
                      </div>

                      <div className="space-y-2">
                        <h3 className="text-xs font-semibold">Comment logs ({commentLogs.length})</h3>
                        {commentLogs.length === 0 && <p className="text-[11px] text-muted-foreground">No DNF or note logs yet.</p>}
                        {commentLogs.map((log) => (
                          <div key={log.id} className="rounded-lg bg-muted/40 p-2 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">{log.logType}</span>
                              <span className="font-mono text-[10px] text-muted-foreground">{shortKey(log.author)}</span>
                              <span className="text-[10px] text-muted-foreground">{timeAgo(log.createdAt)}</span>
                            </div>
                            <p className="mt-1 whitespace-pre-wrap break-words">{log.content}</p>
                          </div>
                        ))}
                      </div>

                      {user ? (
                        <div className="space-y-3">
                          <form onSubmit={handleFound} className="space-y-2 rounded-xl bg-muted/30 p-3">
                            <p className="text-xs font-semibold">Add found log (kind 7516)</p>
                            <textarea
                              value={foundText}
                              onChange={(e) => setFoundText(e.target.value)}
                              placeholder="Found it! Note for other finders"
                              rows={2}
                              className="w-full rounded-lg bg-muted px-3 py-2 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                            {cache.verification && (
                              <textarea
                                value={verificationJson}
                                onChange={(e) => setVerificationJson(e.target.value)}
                                placeholder="Paste signed kind 7517 verification event JSON for verified find"
                                rows={2}
                                className="w-full rounded-lg bg-muted px-3 py-2 font-mono text-[11px] focus:outline-none focus:ring-1 focus:ring-primary"
                              />
                            )}
                            {cache.verification && verificationJson.trim() && (
                              <p className="text-[10px] text-muted-foreground">
                                {(() => {
                                  try {
                                    const parsed = JSON.parse(verificationJson) as Event;
                                    return validateEmbeddedVerification(parsed, cache, user.pubkey)
                                      ? 'Verification event matches this cache and finder'
                                      : 'Verification event does not match this cache or finder';
                                  } catch {
                                    return 'Verification JSON is not valid';
                                  }
                                })()}
                              </p>
                            )}
                            <button
                              type="submit"
                              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
                            >
                              Publish found log
                            </button>
                          </form>
                          <form onSubmit={handleComment} className="space-y-2 rounded-xl bg-muted/30 p-3">
                            <p className="text-xs font-semibold">Add comment log (kind 1111)</p>
                            <div className="flex gap-2">
                              <select
                                value={logType}
                                onChange={(e) => setLogType(e.target.value as GeocacheLogType)}
                                className="rounded-lg bg-muted px-2 py-1.5 text-xs"
                              >
                                {GEO_LOG_TYPES.map((value) => <option key={value} value={value}>{value}</option>)}
                              </select>
                              <input
                                value={logText}
                                onChange={(e) => setLogText(e.target.value)}
                                placeholder="DNF, maintenance or note"
                                className="min-w-0 flex-1 rounded-lg bg-muted px-3 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
                              />
                            </div>
                            <button
                              type="submit"
                              disabled={!logText.trim()}
                              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                            >
                              Publish log
                            </button>
                          </form>
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">Log in to add found or comment logs.</p>
                      )}
                      {latestLogAuthors.size > 0 && (
                        <button
                          type="button"
                          title="Close cache"
                          onClick={() => setSelectedCoord(null)}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-3 w-3" /> Close
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
