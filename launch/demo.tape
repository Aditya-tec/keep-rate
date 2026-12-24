# KeepRate demo GIF: about 13 seconds of `npx keeprate-cli` on the fictional demo home.
#
# Linux or macOS, with VHS and less. From the repository root:
#   pnpm exec tsx launch/scripts/demo-receipt.ts    (writes launch/.demo/env.sh)
#   vhs launch/demo.tape
# Details, including how to record before the npm release: launch/README.md.

Output launch/demo.gif

Require npx
Require less

Set Shell "bash"
Set FontSize 16
Set Width 1000
Set Height 800
Set Padding 20
Set TypingSpeed 60ms
Set Theme "Catppuccin Mocha"

# Off camera: point the shell at the demo home, and page the report so that the summary and then the
# receipt link stay on screen. The output itself is not changed.
Hide
Type "source launch/.demo/env.sh"
Enter
Type `export FORCE_COLOR=1; npx() { command npx "$@" | less -R -P' '; }`
Enter
# Fetch the package now (a no-op if it is already installed in the demo project), so the GIF has no wait.
Type "command npx keeprate-cli --version && clear"
Enter
Sleep 8s
Show

Type "npx keeprate-cli"
Sleep 500ms
Enter
Sleep 6s

# Jump to the end: the Skill Receipt link.
Type "G"
Sleep 5s

Hide
Type "q"
