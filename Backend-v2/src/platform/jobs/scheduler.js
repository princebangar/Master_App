import { logger } from '../logger/logger.js';

/**
 * Runs recurring jobs without overlap.
 *
 * Replaces the loose setInterval calls in the old server.js. setInterval fires on the
 * clock whether or not the last run finished, so a slow run (a big expiry sweep under
 * load) stacks up behind itself. Here the next run is scheduled only after the previous
 * one settles, a throw is logged instead of becoming an unhandled rejection, and stop()
 * waits for a run that is already in flight so shutdown never cuts a job in half.
 *
 * job: { name, everyMs, run: async () => void, runOnStart?: boolean }
 */
export const createScheduler = ({ log = logger } = {}) => {
    const timers = new Map();
    const running = new Set();
    let stopped = true;

    const schedule = (job, delay) => {
        if (stopped) return;
        const timer = setTimeout(async () => {
            timers.delete(job.name);
            const run = (async () => {
                try {
                    await job.run();
                } catch (err) {
                    log.error(`job ${job.name} failed: ${err.message}`, { stack: err.stack });
                }
            })();
            running.add(run);
            await run;
            running.delete(run);
            schedule(job, job.everyMs);
        }, delay);
        timer.unref?.();
        timers.set(job.name, timer);
    };

    return {
        start(jobs) {
            stopped = false;
            for (const job of jobs) {
                if (!job.name || typeof job.run !== 'function' || !(job.everyMs > 0)) {
                    throw new Error(`Invalid job definition: ${JSON.stringify({ name: job.name, everyMs: job.everyMs })}`);
                }
                schedule(job, job.runOnStart ? 0 : job.everyMs);
            }
            log.info(`scheduler started with ${jobs.length} job(s)`);
        },
        async stop() {
            stopped = true;
            for (const t of timers.values()) clearTimeout(t);
            timers.clear();
            await Promise.allSettled([...running]);
        },
        get activeJobs() {
            return [...timers.keys()];
        },
    };
};
