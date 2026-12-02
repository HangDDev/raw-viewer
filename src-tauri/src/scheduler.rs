//! Bounded, staleness aware prefetch scheduler.
//!
//! Every `submit` call replaces the pending queue and the "window" of paths that
//! are still interesting, which invalidates all jobs of the previous keystroke.
//! Two worker threads pick the nearest pending photo first, so the next frame is
//! always extracted before its neighbours and rapid key presses can never spawn
//! an unbounded number of extractions.

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};

use tauri::{AppHandle, Manager};

use crate::cache::AppState;

/// Number of extraction threads feeding the cache.
pub const WORKER_COUNT: usize = 2;

struct Job {
    path: PathBuf,
    /// Distance from the photo that is currently displayed (0 = nearest).
    distance: usize,
    /// True for folder wide warm-up jobs (no window check, lowest priority).
    background: bool,
}

#[derive(Default)]
struct State {
    /// Paths the frontend currently cares about.
    window: HashSet<PathBuf>,
    pending: Vec<Job>,
    /// Folder warm-up queue, served only when the window is empty.
    background: VecDeque<PathBuf>,
    inflight: HashSet<PathBuf>,
}

pub struct PrefetchScheduler {
    state: Mutex<State>,
    signal: Condvar,
}

impl PrefetchScheduler {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(State::default()),
            signal: Condvar::new(),
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Replaces the window. `paths` must be ordered nearest first.
    pub fn submit(&self, paths: Vec<PathBuf>) {
        let mut state = self.lock();

        // Everything queued for the previous photo is obsolete.
        state.window = paths.iter().cloned().collect();
        state.pending.clear();

        for (distance, path) in paths.into_iter().enumerate() {
            if state.inflight.contains(&path) {
                continue;
            }
            state.pending.push(Job {
                path,
                distance,
                background: false,
            });
        }

        drop(state);
        self.signal.notify_all();
    }

    /// Background warm-up for a whole folder; always yields to the window.
    pub fn warm(&self, paths: Vec<PathBuf>) {
        let mut state = self.lock();
        state.background = paths.into_iter().collect();
        drop(state);
        self.signal.notify_all();
    }

    /// Pops the nearest pending job without blocking.
    fn pop_nearest(state: &mut State) -> Option<Job> {
        let mut nearest: Option<usize> = None;
        for (index, job) in state.pending.iter().enumerate() {
            let is_nearer = nearest
                .map(|current| job.distance < state.pending[current].distance)
                .unwrap_or(true);
            if is_nearer {
                nearest = Some(index);
            }
        }

        let index = nearest?;
        let job = state.pending.remove(index);
        state.inflight.insert(job.path.clone());
        Some(job)
    }

    /// Pops the next job: window jobs first, folder warm-up afterwards.
    fn pop_next(state: &mut State) -> Option<Job> {
        if let Some(job) = Self::pop_nearest(state) {
            return Some(job);
        }

        while let Some(path) = state.background.pop_front() {
            if state.inflight.contains(&path) {
                continue;
            }
            state.inflight.insert(path.clone());
            return Some(Job {
                path,
                distance: usize::MAX,
                background: true,
            });
        }

        None
    }

    fn wait_for_job(&self) -> Option<Job> {
        let mut state = self.lock();
        loop {
            if let Some(job) = Self::pop_next(&mut state) {
                return Some(job);
            }
            state = self
                .signal
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
    }

    fn is_current(&self, path: &Path) -> bool {
        self.lock().window.contains(path)
    }

    fn finish(&self, path: &Path) {
        self.lock().inflight.remove(path);
    }

    /// Long lived worker loop; the caller owns the thread.
    pub fn run_worker(&self, app: &AppHandle) {
        while let Some(job) = self.wait_for_job() {
            // Window jobs are only useful while the user still cares about them;
            // folder warm-up jobs stay valid until they are served.
            let still_wanted = job.background || self.is_current(&job.path);
            if still_wanted {
                let state = app.state::<AppState>();
                if state.thumbs.get(&job.path).is_none() {
                    let _ = state.thumbs.load(&job.path);
                }
            }
            self.finish(&job.path);
        }
    }

    /// Spawns the fixed size worker pool.
    pub fn spawn_workers(app: &AppHandle) {
        for index in 0..WORKER_COUNT {
            let worker_app = app.clone();
            let spawned = std::thread::Builder::new()
                .name(format!("prefetch-worker-{index}"))
                .spawn(move || {
                    let state = worker_app.state::<AppState>();
                    state.scheduler.run_worker(&worker_app);
                });

            if spawned.is_err() {
                break;
            }
        }
    }

    #[cfg(test)]
    fn take_for_test(&self) -> Option<(PathBuf, usize)> {
        let mut state = self.lock();
        Self::pop_next(&mut state).map(|job| (job.path, job.distance))
    }

    #[cfg(test)]
    fn take_background_for_test(&self) -> Option<(PathBuf, bool)> {
        let mut state = self.lock();
        Self::pop_next(&mut state).map(|job| (job.path, job.background))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn path(name: &str) -> PathBuf {
        PathBuf::from(name)
    }

    #[test]
    fn background_warm_up_yields_to_the_window() {
        let scheduler = PrefetchScheduler::new();
        scheduler.warm(vec![path("bg1.arw"), path("bg2.arw")]);
        scheduler.submit(vec![path("win.arw")]);

        assert_eq!(
            scheduler.take_background_for_test(),
            Some((path("win.arw"), false))
        );
        assert_eq!(
            scheduler.take_background_for_test(),
            Some((path("bg1.arw"), true))
        );
        assert_eq!(
            scheduler.take_background_for_test(),
            Some((path("bg2.arw"), true))
        );
    }

    #[test]
    fn takes_nearest_pending_job_first() {
        let scheduler = PrefetchScheduler::new();
        scheduler.submit(vec![path("a.arw"), path("b.arw"), path("c.arw")]);

        assert_eq!(
            scheduler.take_for_test().map(|(_, distance)| distance),
            Some(0)
        );
        assert_eq!(
            scheduler.take_for_test().map(|(_, distance)| distance),
            Some(1)
        );
        assert_eq!(
            scheduler.take_for_test().map(|(_, distance)| distance),
            Some(2)
        );
        assert!(scheduler.take_for_test().is_none());
    }

    #[test]
    fn resubmit_invalidates_queued_jobs() {
        let scheduler = PrefetchScheduler::new();
        scheduler.submit(vec![path("a.arw"), path("b.arw")]);
        let _ = scheduler.take_for_test(); // "a" is now in flight

        scheduler.submit(vec![path("c.arw"), path("d.arw")]);

        assert_eq!(
            scheduler.take_for_test().map(|(job, _)| job),
            Some(path("c.arw"))
        );
        assert_eq!(
            scheduler.take_for_test().map(|(job, _)| job),
            Some(path("d.arw"))
        );
        assert!(
            scheduler.take_for_test().is_none(),
            "jobs from the previous keystroke must be dropped"
        );
    }

    #[test]
    fn skips_paths_that_are_already_in_flight() {
        let scheduler = PrefetchScheduler::new();
        scheduler.submit(vec![path("a.arw")]);
        let _ = scheduler.take_for_test();

        scheduler.submit(vec![path("a.arw"), path("b.arw")]);

        assert_eq!(
            scheduler.take_for_test().map(|(job, _)| job),
            Some(path("b.arw"))
        );
    }

    #[test]
    fn tracks_the_current_window() {
        let scheduler = PrefetchScheduler::new();
        scheduler.submit(vec![path("a.arw")]);
        assert!(scheduler.is_current(Path::new("a.arw")));

        scheduler.submit(vec![path("b.arw")]);
        assert!(!scheduler.is_current(Path::new("a.arw")));
        assert!(scheduler.is_current(Path::new("b.arw")));
    }
}
