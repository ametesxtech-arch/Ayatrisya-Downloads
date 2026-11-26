import React, { useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Search } from 'lucide-react';

interface ManualChapter {
  id: number;
  title: string;
  body: string[];
}

const CHAPTERS: ManualChapter[] = [
  {
    id: 1,
    title: 'What is Ayatrisya Sync?',
    body: [
      'Ayatrisya Sync is a local-first, end-to-end encrypted multi-device synchronization system. It lets you continue your conversations, AI memories, Canvas projects, generated documents (PDF, DOCX, XLSX, PPTX, ZIP), and workspace preferences across your laptop, desktop, phone, and tablet using the same signed-in Ayatrisya account.',
      'Your device always keeps its own local IndexedDB copy first. Even without an internet connection, Ayatrisya continues working normally and queues pending changes until you reconnect.',
    ],
  },
  {
    id: 2,
    title: 'How synchronization works.',
    body: [
      '1. Local changes are hashed (SHA-256) and compared against the remote manifest for your account.',
      '2. Only changed or missing items (deltas) are encrypted locally with AES-256-GCM and uploaded to the sync relay.',
      '3. Large binary files are split into 256 KB chunks, deduplicated by SHA-256 hash, and transferred with resumable chunk tracking.',
      '4. Receiving devices download the encrypted deltas, verify the AES-GCM authentication tag and SHA-256 integrity hash, decrypt locally, and write to their own IndexedDB.',
    ],
  },
  {
    id: 3,
    title: 'First-time setup.',
    body: [
      '1. Sign in to Ayatrisya on your primary device.',
      '2. Click the Sync button in the top navigation bar to open the Ayatrisya Sync dashboard.',
      '3. Your device automatically enrolls with a unique Device ID, per-device ECDH P-256 key pair, and a 256-bit AES-GCM Data Encryption Key (DEK).',
      '4. Open the Security tab and export a Recovery Bundle protected by a strong recovery passphrase (at least 8 characters).',
    ],
  },
  {
    id: 4,
    title: 'Adding a new device.',
    body: [
      'Sign in with the exact same Ayatrisya account on your second device (for example, your phone or secondary laptop). Open the Sync dashboard to enroll it.',
      'To decrypt existing encrypted data on the new device, either import your Recovery Bundle in the Security tab using your passphrase, or click "Send Encryption Key" next to the new device from an already-authorized online device in the Devices tab.',
    ],
  },
  {
    id: 5,
    title: 'Signing into the same account.',
    body: [
      'Ayatrisya Sync strictly binds every device and synchronized record to your verified account UID. Cross-account synchronization is blocked at the API layer. Guest sessions cannot enroll in multi-device sync.',
    ],
  },
  {
    id: 6,
    title: 'Manual synchronization.',
    body: [
      'Click "Sync now" in the Overview tab at any time. Ayatrisya authenticates your session and device token, checks online devices, compares local and remote manifests, transfers encrypted changes, verifies hashes, resolves safe conversation merges, and updates your sync history.',
    ],
  },
  {
    id: 7,
    title: 'Automatic synchronization.',
    body: [
      'Automatic Sync is disabled by default and never turns on without your explicit consent. When enabled in Preferences (or Overview), Ayatrisya watches for local changes and online peer devices, syncing deltas automatically in the background. You can pause or disable it immediately at any time.',
    ],
  },
  {
    id: 8,
    title: 'Understanding online and offline devices.',
    body: [
      'Each active device sends authenticated heartbeats every 25 seconds. A device is shown as Online only if its last heartbeat was within the 45-second presence window. Closing the browser, putting a laptop to sleep, or losing Wi-Fi causes the device to transition to Offline automatically.',
    ],
  },
  {
    id: 9,
    title: 'Choosing what data to synchronize.',
    body: [
      'In the Preferences tab, you can independently toggle five categories: Conversations, AI Memory, Generated Artifacts, Projects, and User Preferences. Device-specific API keys, tokens, passwords, and local model binaries are always excluded from synchronization.',
    ],
  },
  {
    id: 10,
    title: 'Understanding encryption.',
    body: [
      'When Client-Side Encryption is enabled, payloads are encrypted in your browser/app using AES-256-GCM with a unique 96-bit random IV per write and Authenticated Additional Data (uid, category, objectId). The sync server stores ciphertext and routing metadata only—never your plaintext encryption key or passphrase.',
    ],
  },
  {
    id: 11,
    title: 'Creating a recovery passphrase.',
    body: [
      'Choose a memorable passphrase of at least 8 characters (we recommend 4+ random words). Ayatrisya derives a wrapping key using PBKDF2-HMAC-SHA256 with 310,000 iterations and a random 128-bit salt. Your passphrase is never stored or transmitted.',
    ],
  },
  {
    id: 12,
    title: 'Exporting a recovery bundle.',
    body: [
      'Go to Security → enter your recovery passphrase → click "Export Recovery Bundle". Copy or save the generated JSON bundle in a password manager or offline backup. It contains your wrapped DEK, key fingerprint, salt, and IV—never your plaintext key.',
    ],
  },
  {
    id: 13,
    title: 'Importing a key bundle on a new device.',
    body: [
      'On your new device, open Security → paste your Recovery Bundle JSON → enter the same recovery passphrase → click "Import Key Bundle". Ayatrisya validates the JSON, bundle version, AES-GCM tag, and key fingerprint, distinguishing invalid passphrases from corrupted or unsupported bundles.',
    ],
  },
  {
    id: 14,
    title: 'What happens when a device is lost?',
    body: [
      'Open the Devices tab on any remaining trusted device and click Revoke (or Remove) next to the lost device. Its device token is immediately invalidated on the server so it can no longer push, pull, or heart-beat.',
      'Important limitation: revoking a device blocks all future synchronization, but cannot remotely wipe data that was already decrypted and stored locally on that device while it was offline.',
    ],
  },
  {
    id: 15,
    title: 'What happens when a device is offline?',
    body: [
      'You can keep chatting, editing projects, and generating files offline. Pending changes remain safely in your local IndexedDB. If you attempt a manual two-device sync while a required peer device is offline, Ayatrisya reports which device is unavailable and preserves your pending changes for later.',
    ],
  },
  {
    id: 16,
    title: 'Resolving synchronization conflicts.',
    body: [
      'For conversations, messages from multiple offline devices merge deterministically by timestamp and message ID without losing replies. For project files or records edited simultaneously on two offline devices, Ayatrisya detects the version mismatch, preserves both versions, and displays a Conflict Resolution card in Overview where you can compare and choose Keep Local or Keep Remote.',
    ],
  },
  {
    id: 17,
    title: 'Understanding pending changes.',
    body: [
      'The pending indicator in the top bar and Overview shows local edits or unresolved conflicts waiting to be reconciled. Once a sync completes and integrity is verified, the pending counter resets to zero.',
    ],
  },
  {
    id: 18,
    title: 'Understanding transfer progress.',
    body: [
      'During synchronization, the progress bar reports real phases (authenticating, comparing, uploading, downloading, verifying) and actual bytes transferred versus estimated total bytes—never fabricated percentages.',
    ],
  },
  {
    id: 19,
    title: 'Pausing and resuming synchronization.',
    body: [
      'You can disable Automatic Sync in Overview or Preferences at any time (with a confirmation prompt to prevent accidental pauses). Interrupted chunked file transfers automatically resume from the last verified chunk on the next sync.',
    ],
  },
  {
    id: 20,
    title: 'Removing and revoking devices.',
    body: [
      'Revoking a device marks its enrollment status as Revoked and blocks its token while keeping it visible in your device audit list. Removing a device deletes its registration record completely. Both actions require confirmation.',
    ],
  },
  {
    id: 21,
    title: 'Troubleshooting common errors.',
    body: [
      '• "Sign in to Ayatrisya to use multi-device Sync": Sign out and sign back in if your Firebase session expired.',
      '• "Device access has been revoked": Re-enroll the device only if you trust it.',
      '• "Incorrect recovery passphrase": Check caps lock and confirm you are using the passphrase created when exporting that bundle.',
      '• "Recovery bundle is not valid JSON / corrupted": Ensure the entire JSON text was copied without truncation.',
    ],
  },
  {
    id: 22,
    title: 'Data privacy and security limitations.',
    body: [
      'Ayatrisya Sync uses client-side AES-256-GCM encryption for synchronized payloads and HTTPS in transit. However, if you lose ALL enrolled devices AND lose your Recovery Bundle or forget your recovery passphrase, encrypted payloads on the server cannot be recovered by support or anyone else.',
    ],
  },
  {
    id: 23,
    title: 'Frequently asked questions.',
    body: [
      'Q: Does Ayatrisya Sync upload my API keys or .env secrets? A: No. Both the client and server actively strip and reject sensitive credential fields.',
      'Q: Do all my devices need to be online at the same time? A: No, except when you explicitly require a specific peer device to be online. Otherwise any online device can sync its encrypted deltas with the relay.',
      'Q: Can I use Ayatrisya completely offline? A: Yes. Local-first IndexedDB storage never blocks on cloud availability.',
    ],
  },
];

export function SyncManual() {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return CHAPTERS;
    return CHAPTERS.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.body.some((p) => p.toLowerCase().includes(q)),
    );
  }, [query]);

  return (
    <section
      className="mt-4 rounded-xl border border-white/[.08] bg-white/[.02]"
      aria-label="Ayatrisya Sync Manual"
      data-testid="sync-manual"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-white/[.03] rounded-xl cursor-pointer"
      >
        <span className="flex items-center gap-2 font-semibold text-white text-xs">
          <BookOpen size={14} className="text-violet-300" />
          Ayatrisya Sync Manual (23 Chapters)
        </span>
        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
      </button>

      {expanded && (
        <div className="border-t border-white/[.08] p-4 space-y-4 text-xs text-slate-300">
          {/* Search */}
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-2.5 text-slate-400" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search manual chapters..."
              className="w-full rounded-lg border border-white/10 bg-black/30 pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-500"
            />
          </div>

          {/* Illustrative Diagram */}
          <div className="rounded-lg border border-white/[.07] bg-[#0d0f15] p-3 font-mono text-[10px] text-slate-300 overflow-x-auto">
            <div className="text-violet-300 font-semibold mb-1">Architecture & Key Flow</div>
            <pre className="leading-relaxed whitespace-pre">{`[Device A: IndexedDB] --(AES-256-GCM + AAD)--> [Encrypted Sync Relay] --(AES-256-GCM)--> [Device B: IndexedDB]
       |                                                                                      ^
       +---(ECDH P-256 Key Transfer / PBKDF2 310k Recovery Bundle: Never Plaintext on Server)-+`}</pre>
          </div>

          {/* Table of Contents */}
          <div className="rounded-lg border border-white/[.06] bg-black/20 p-3">
            <div className="font-semibold text-white mb-2">Table of Contents</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
              {filtered.map((ch) => (
                <a
                  key={ch.id}
                  href={`#sync-manual-ch-${ch.id}`}
                  className="text-[11px] text-violet-300 hover:underline truncate"
                >
                  {ch.id}. {ch.title}
                </a>
              ))}
            </div>
          </div>

          {/* Chapters */}
          <div className="space-y-4">
            {filtered.map((ch) => (
              <article
                key={ch.id}
                id={`sync-manual-ch-${ch.id}`}
                className="space-y-1.5 border-b border-white/[.05] pb-3 last:border-b-0"
              >
                <h4 className="font-semibold text-white text-xs">
                  {ch.id}. {ch.title}
                </h4>
                {ch.body.map((para, idx) => (
                  <p key={idx} className="text-[11px] leading-relaxed text-slate-300">
                    {para}
                  </p>
                ))}
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
