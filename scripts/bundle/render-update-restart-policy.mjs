// Signed Compose keeps its normal default. A fenced updater can tighten restart
// to "no" at creation, so a Docker restart cannot resurrect a partial cohort.
import fs from 'node:fs';
import path from 'node:path';
export function renderUpdateRestartPolicy(production) {
  for (const role of ['data','valkey','backend','cms','media','observability']) {
    const directory=path.join(production,role);
    if (!fs.existsSync(directory)) continue;
    for (const name of ['start.sh','live-runtime.sh']) {
      const file=path.join(directory,name);
      if (!fs.existsSync(file)) continue;
      const before=fs.readFileSync(file,'utf8');
      if (!before.includes('# DARSHAN guarded restart policy')) {
        const newline=before.indexOf('\n');
        const guard='# DARSHAN guarded restart policy\ncase "${DARSHAN_UPDATE_RESTART_POLICY:-unless-stopped}" in no|unless-stopped) ;; *) echo "Invalid coordinated restart policy" >&2; exit 2 ;; esac\n';
        fs.writeFileSync(file,before.slice(0,newline+1)+guard+before.slice(newline+1));
      }
    }
    for (const name of fs.readdirSync(directory).filter(n=>/^docker-compose(?:\.[a-z-]+)?\.yml$/.test(n))) {
      const file=path.join(directory,name), before=fs.readFileSync(file,'utf8');
      const after=before.replace(/^(\s*restart:\s*)unless-stopped\s*$/gm,'$1${DARSHAN_UPDATE_RESTART_POLICY:-unless-stopped}');
      if (after!==before) fs.writeFileSync(file,after);
    }
  }
}
if (process.argv[1]===new URL(import.meta.url).pathname) renderUpdateRestartPolicy(process.argv[2]);
