// Spec 6.9, for the npm package name `keeprate-cli`; hosts come from config/origins.json. The flags must match
// README.md: scripts/deno-paranoid.ts runs the README's command in CI and compares these with it.

const ENV =
  'HOME,USERPROFILE,APPDATA,LOCALAPPDATA,XDG_CONFIG_HOME,XDG_CACHE_HOME,XDG_DATA_HOME,CLAUDE_CONFIG_DIR,CLAUDE_CODE_PLUGIN_CACHE_DIR,NO_COLOR,FORCE_COLOR';
const READ = '$HOME/.claude,$HOME/.claude.json,$HOME/.agents,$HOME/.local/share/skills,./.claude';
const STATE = '$HOME/.config/keeprate,$HOME/.cache/keeprate';

const host = (origin: string): string =>
  origin.replace(/^https?:\/\//, '').replace('CF_SUBDOMAIN', '<CF_SUBDOMAIN>');

export function paranoidCommands(siteOrigin: string, apiOrigin: string): { local: string; share: string } {
  return {
    local: `deno run --allow-read=${READ} \\
  --allow-env=${ENV} \\
  npm:keeprate-cli`,
    share: `deno run \\
  --allow-read=${READ},${STATE} \\
  --allow-env=${ENV} \\
  --allow-write=${STATE} \\
  --allow-net=${host(siteOrigin)},${host(apiOrigin)} \\
  npm:keeprate-cli share`,
  };
}
