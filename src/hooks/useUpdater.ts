import { useCallback, useEffect, useRef, useState } from "react";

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

export interface UpdaterApi {
  /** `null` while no update is pending (or after it was dismissed). */
  update: AvailableUpdate | null;
  phase: UpdatePhase;
  downloaded: number;
  /** Total bytes reported by the server, `null` when unknown. */
  total: number | null;
  error: string | null;
  install: () => void;
  dismiss: () => void;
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
export function useUpdater(): UpdaterApi {
  const [update, setUpdate] = useState<AvailableUpdate | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [downloaded, setDownloaded] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = useRef<Update | null>(null);
  const dismissed = useRef(false);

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

        if (cancelled || dismissed.current || !found) {
          if (found) void found.close().catch(() => {});
          return;
        }

        pending.current = found;
        setUpdate({
          version: found.version,
          currentVersion: found.currentVersion,
          notes: found.body?.trim() || null,
        });
      })();
    }, CHECK_DELAY_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);

      const lingering = pending.current;
      pending.current = null;
      if (lingering) void lingering.close().catch(() => {});
    };
  }, []);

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
    dismissed.current = true;
    setUpdate(null);
    setPhase("idle");
    setDownloaded(0);
    setTotal(null);
    setError(null);
  }, []);

  return { update, phase, downloaded, total, error, install, dismiss };
}
