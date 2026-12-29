import { useCallback, useEffect, useRef, useState } from "react";

import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import type { Update } from "@tauri-apps/plugin-updater";

/** Let the first photo render before competing with the network. */
const CHECK_DELAY_MS = 2500;
/** Give up quietly when GitHub is unreachable or very slow. */
const CHECK_TIMEOUT_MS = 10_000;

export interface AvailableUpdate {
  version: string;
  currentVersion: string;
  notes: string | null;
}

export type UpdatePhase = "idle" | "downloading" | "installing" | "error";

/** `useToasts().push` compatible signature. */
export type UpdateNotice = (text: string, kind?: "info" | "error") => void;

export interface UpdaterApi {
  /** `null` while no update is available. */
  update: AvailableUpdate | null;
  /** True only when the user opened the update modal (startup checks stay quiet). */
  promptOpen: boolean;
  phase: UpdatePhase;
  downloaded: number;
  /** Total bytes reported by the server, `null` when unknown. */
  total: number | null;
  error: string | null;
  /** Running app version, read once from `getVersion()`. */
  currentVersion: string;
  /** A manual check is in flight. */
  checking: boolean;
  openPrompt: () => void;
  install: () => void;
  dismiss: () => void;
  /** User triggered check: reports "up to date" / "failed" through toasts. */
  checkNow: () => void;
}

function describe(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  return typeof cause === "string" ? cause : "未知錯誤";
}

/**
 * Silent startup update check plus the download / install flow.
 *
 * A failed check (offline, rate limited, GitHub outage, no release published
 * yet) is swallowed on purpose: culling must never be interrupted by the
 * updater. Only an update the user explicitly accepted can surface an error.
 */
export function useUpdater(notify: UpdateNotice): UpdaterApi {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [promptOpen, setPromptOpen] = useState(false);
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentVersion, setCurrentVersion] = useState("");
  const [checking, setChecking] = useState(false);

  const pending = useRef<Update | null>(null);
  /** Guards against double clicks / overlapping manual checks. */
  const busy = useRef(false);

  // Version badge in the status bar (falls back to the update payload below).
  useEffect(() => {
    let cancelled = false;

    void getVersion()
      .then((version) => {
        if (!cancelled) setCurrentVersion(version);
      })
      .catch(() => {
        /* browser dev mode: no Tauri runtime, the badge stays empty */
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const adopt = useCallback((found: Update, openModal: boolean) => {
    const previous = pending.current;
    if (previous && previous !== found) void previous.close().catch(() => {});

    pending.current = found;
    setUpdate({
      version: found.version,
      currentVersion: found.currentVersion,
      notes: found.body?.trim() || null,
    });
    // The plugin knows the running version even when getVersion() is missing.
    setCurrentVersion((current) => current || found.currentVersion);
    if (openModal) setPromptOpen(true);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const timer = window.setTimeout(() => {
      void (async () => {
        let found: Update | null = null;
        try {
          found = await check({ timeout: CHECK_TIMEOUT_MS });
        } catch {
          // Offline, GitHub unreachable or no published release: stay silent.
          return;
        }

        if (cancelled || !found) {
          if (found) void found.close().catch(() => {});
          return;
        }

        // Background check stays non-intrusive: surface a status-bar badge only.
        adopt(found, false);
      })();
    }, CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);

      const lingering = pending.current;
      pending.current = null;
      if (lingering) void lingering.close().catch(() => {});
    };
  }, [adopt]);

  const openPrompt = useCallback(() => {
    if (update !== null) setPromptOpen(true);
  }, [update]);

  const install = useCallback(() => {
    const target = pending.current;
    if (!target) return;

    setPhase("downloading");
    setDownloaded(0);
    setTotal(null);
    setError(null);

    void (async () => {
      try {
        await target.downloadAndInstall((event) => {
          switch (event.event) {
            case "Started":
              setPhase("downloading");
              setTotal(event.data.contentLength ?? null);
              break;
            case "Progress":
              setDownloaded((current) => current + event.data.chunkLength);
              break;
            default:
              setPhase("installing");
              break;
          }
        });

        // Windows already handed over to the installer; macOS needs the restart.
        await relaunch();
      } catch (cause) {
        setPhase("error");
        setError(describe(cause));
      }
    })();
  }, []);

  const dismiss = useCallback(() => {
    setPromptOpen(false);
    setPhase("idle");
    setDownloaded(0);
    setTotal(null);
    setError(null);
  }, []);

  /**
   * User triggered check (status bar version badge).
   *
   * Unlike the startup check this one talks back: "already up to date" and
   * network failures are reported through toasts, and an already-discovered
   * update opens the modal directly without re-fetching.
   */
  const checkNow = useCallback(() => {
    if (busy.current) return;
    if (phase === "downloading" || phase === "installing") return;
    if (update !== null) {
      setPromptOpen(true);
      return;
    }

    busy.current = true;
    setChecking(true);

    void (async () => {
      try {
        const found = await check({ timeout: CHECK_TIMEOUT_MS });

        if (!found) {
          notify(`目前已是最新版本${currentVersion ? ` v${currentVersion}` : ""}`);
          return;
        }

        adopt(found, true);
      } catch {
        notify("檢查更新失敗，請稍後再試", "error");
      } finally {
        busy.current = false;
        setChecking(false);
      }
    })();
  }, [adopt, currentVersion, notify, phase, update]);

  return {
    update,
    promptOpen,
    phase,
    downloaded,
    total,
    error,
    currentVersion,
    checking,
    openPrompt,
    install,
    dismiss,
    checkNow,
  };
}
