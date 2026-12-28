// The one limit of a run in the cloud, whatever its ticket: GitHub's machine ends it there. This Mac can't pause
// such a run, and only its own agent says what it used, so all of the dollars count toward the daily limit from
// its start. Runs on the Mac have no limit but that daily one (pause.ts).
export const CLOUD_LIMIT = { minutes: 180, usd: 37.5 };
