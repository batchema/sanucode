# Sanu Code

Sanu Code is this fork, built from source to run beside an installed T3 Code. It keeps its own
data in `~/.sanucode`, so the installed app, its database, and its connections stay untouched.

## Set up

Install `vp` ([Install vp](../../README.md#install-vp)), clone the fork, and run in the checkout:

```sh
vp i
./scripts/sanucode link
```

This links `sanucode` and its alias `sn` in `~/.local/bin` to that checkout, so `git pull` also
updates the command. `sn help` lists every command. Sanu Code runs on the Node version pinned in
`package.json`, even when a Node version manager such as nvm selects another one.

| Command                         | What it does                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------- |
| `sn build`                      | Builds this checkout, including uncommitted edits                                              |
| `sn install`                    | Installs the last local Mac build and restarts Sanu Code                                       |
| `sn update`                     | Builds the fork’s latest `main` from GitHub, installs it and restarts the Mac app              |
| `sn update --latest-sanuwriter` | Updates Sanu Code and includes the latest Sanu Writer from GitHub                              |
| `sn phone [ref]`                | Builds the mobile app from GitHub `main` or a ref and installs it on your iPhone               |
| `sn link`                       | Points the CLI commands at this checkout                                                       |
| `sn app`                        | Opens the desktop app straight from the checkout                                               |
| `sn`                            | Opens the web app at `http://localhost:5733`. Open the `pairingUrl` it prints once per browser |

If you used the old CLI, change `sn build && sn update` to `sn build && sn install` for local
builds. To create the command links, use `./scripts/sanucode link` in place of
`./scripts/sanucode install`.

The app, `sn app`, and `sn` share their data and port, so run one at a time. `sn app` and `sn` run
only while their command does; keep its terminal open while you need it, including from your phone.

## The Sanu Code app

Sanu Code installs beside T3 Code in `/Applications`. Building takes several minutes and needs
Rust and the Xcode Command Line Tools. Installing needs `tmux` (`brew install tmux`).

### Update connected machines

When **Update** appears in the sidebar, open it to review the machines and the commit on
`main`. To stagger restarts, click **Update** beside one machine. This updates only that
machine and its providers, regardless of the checkboxes. Reopen **Update** for the others.
To update several machines together, use the checkboxes and the button at the bottom.
All eligible machines start selected.

Selected servers restart automatically. If you include the Mac app from that Mac, it asks when to
restart once the build is ready. Choose **Later** to keep working and reopen the prompt
from the sidebar. Updating the Mac from another device restarts it without a second prompt.
Restarting a machine can interrupt its threads and terminals.
Offline machines can catch up when they reconnect. A separate T3 Code installation keeps
its own update path.

Each machine needs GitHub access and enough space to build a fresh checkout. Linux servers
keep running during the build, then restart after the new server passes its checks. If
`main` moves before a machine starts its build, check for updates again. For build failures,
see `~/.sanucode/build.log` on that machine.

**Upgrading an existing installation** takes one manual update per machine. On the Mac, run
`git pull --ff-only` in the linked `main` checkout, then `sn update`. On each Linux host,
open an independent SSH session and run these commands in the dedicated `main` checkout.

```sh
sn down
git pull --ff-only
sn build
sn up
```

### Update only the Mac from GitHub

Run `sn update` to build the fork’s `main` branch in a temporary folder. Your checkout and
local build stay untouched. Once the build succeeds the app restarts immediately, interrupting
local threads and terminals. Save your work first. The install log is in `~/.sanucode/update.log`.

To choose when to restart, use **Sanu Code → Build Latest** in the Mac app. Click the build item
again to find the log. Choose **Restart Now**, **When Threads Finish**, or **Later**. Waiting
includes queued local work and threads waiting for your input. You can choose **Cancel Scheduled
Restart** from the same menu. **Restart & Update** reopens the prompt. Independent remote servers
keep running.

Both routes reuse the installed Sanu Writer bundle if present. To refresh it too, run
`sn update --latest-sanuwriter` or check **Also get the latest Sanu Writer** in the menu.
Building Sanu Writer’s `main` branch needs Git access to `batchema/sanuwriter` and
`batchema/assistant-runtime`, both private. If that build fails, the installed app stays as it is.

### Install from your checkout

Run `sn build`, then `sn install`. The first command replaces the dependencies used by `sn` and
`sn app`, so stop those before building. The installed app can stay open during the build.
Keep the Clerk keys from `.env.example` out of your `.env` to avoid a T3 Connect sign-in that
cannot finish.

A local build only bundles Sanu Writer when you supply its editor module through
`SANU_EDITOR_PATH`. If you install a build without it, use `sn update --latest-sanuwriter`
to include Sanu Writer again.

Both `sn install` and `sn update` restart the app in a detached process. An agent in Sanu Code
can run either as its last step. Its turn ends when the app quits.

### Code signing

On macOS, **Settings → About → Code signing** applies to **Build Latest**, `sn update` and
`sn build` on this Mac. **Automatic** uses the only valid Apple Development certificate
in Keychain. If there are none or several, it uses **Ad hoc** signing, which can cause
macOS to ask for access again after updates. Choose a specific certificate to keep a
consistent identity. If that certificate becomes unavailable, the build stops.

Override the setting for one build with `sn build --sign adhoc`, `sn build --sign auto`, or
`sn build --sign "Apple Development: …"`. Use the full name or 40-character fingerprint from
`security find-identity -v -p codesigning`. Use the fingerprint if two certificates share a name.
The private key stays in Keychain.

Once you use the app, stop using
`sn app`: each encrypts saved connections with its own key, so neither can read the other's. If
saved connections stop loading or saving, quit Sanu Code, rename
`~/.sanucode/userdata/connection-catalog.json`, and pair them again.

The app leaves the `t3` command and `t3code://` links to T3 Code. Links that return through one,
such as a pairing link opened in a browser or the end of a ChatGPT sign-in, open T3 Code. Paste
pairing links into Sanu Code instead.

## Move over from T3 Code

`sn import` replaces Sanu Code's data with a copy of the installed T3 Code's projects, threads,
settings, keybindings, and display preferences. It saves the previous Sanu Code data in
`~/.sanucode/backup` and refuses to run while Sanu Code is open.

1. Let running threads in T3 Code finish.
2. Quit and reopen T3 Code once. It closes inactive agent sessions on start, and the import skips
   any thread whose session is still open.
3. Quit Sanu Code, then run `sn import`. It prints the threads each project received. Skipped
   threads stay readable in T3 Code.

Treat the import as a one-time move: running it again later replaces everything you did in Sanu
Code. It does not bring sign-ins, paired phones and machines, scheduled tasks, or secrets.
Reconnect devices as described below.

## Install the mobile app on your iPhone

`sn phone` builds the Nitro mobile app from the fork's `main` branch on GitHub and installs a
Release build as **Sanu Code** (`com.batchema.sanucode.local`) on a connected iPhone. It installs
over the copy already there, so its data and paired environments stay. To try unmerged work, pass a
branch, tag or commit, such as `sn phone feat/my-change`. A ref in your checkout wins over a
GitHub branch of the same name, so unpushed commits work too.

It needs Xcode signed in to a paid Apple developer account under **Xcode → Settings → Accounts**
and an iPhone with Developer Mode on that trusts this Mac. Connect and
unlock it first: the command checks before building and stops with a message if the phone is
missing or locked. If several iPhones are connected, it asks which one; `--device <name>` picks
one. If Xcode has several teams, choose one with `--team <team ID>`.

The first build takes several minutes. Later builds reuse a separate checkout, dependencies and
Xcode build products in `~/.sanucode/phone-build`. Your working copy stays untouched. When the
lockfile changes, the command copies matching dependencies from your checkout or installs the
ref's own. To reclaim disk space, delete `~/.sanucode/phone-build` between runs. The next build
will start from scratch. The log is in `~/.sanucode/phone.log`.

If the phone locks during the build, the command waits up to ten minutes for you to unlock it.
It keeps the project's build number, checks the installed copy and opens Sanu Code.

The app has no widget or share extension, because those need provisioning the personal app
doesn't have.

## Connect your phone

Sanu Code has no T3 Connect, because official builds carry the relay configuration and a build
from source does not. Phones and other machines reach it over your local network or Tailscale.

1. Open the Sanu Code app or `sn app`, open **Settings → Sharing & access**, and turn on
   **Network access**. The app restarts.
2. Create a pairing link with an address your phone can reach, such as your computer's Tailscale
   address.
3. In the mobile app, open **Settings → Environments → Add environment** and scan the QR code.

Pair from the desktop app, which lists your computer's network addresses. The paired phone also
reaches `sn`, whose server listens on every interface at the same port. Plain HTTP works over
Tailscale. For HTTPS, enable HTTPS certificates for your tailnet, then use `sn --share --built`.

## Connect other machines

For each machine running T3 Code that you want to control from Sanu Code:

1. Let it accept network connections: run `t3 up --lan` on a command-line host, or turn on
   **Network access** in its desktop app.
2. Run `t3 pair` on that machine.
3. In Sanu Code, open **Settings → Environments → Add environment** and paste the link. If its
   address is not reachable from your computer, replace the host with the machine's Tailscale
   name or address and keep the port.

This adds a new sign-in on that machine, and T3 Code's existing connection keeps working. Features
unique to this fork only work on machines that run Sanu Code.

## Day to day

- Use the sidebar to update connected machines. To update a foreground `sn` session, pull
  changes in the checkout and restart it. Install iPhone updates with `sn phone`.
- Keep T3 Code installed as a fallback, but never run agents in the same worktree from both apps.
- Once you stop using T3 Code, remove its environment from your phone and other clients.

### Sync with upstream

In this fork’s Sanu Code project, ask `Use the sync-upstream skill to sync this fork once.`
to check for new commits on `pingdotgg/t3code` and prepare a PR for review.

To run automatically, ask `Schedule sync-upstream every 6 hours.` or
`Schedule sync-upstream at 09:00 on weekdays.` Each run starts in a new thread and worktree.
It skips the merge while a sync PR is open or there are no new commits.

Change the timing in **Settings → Scheduled tasks → Sync Sanu Code with upstream** or ask
`Change sync-upstream to Mondays at 09:00.` You can also pause and resume the task there.
Fixed times use the project server’s time zone. A one-off sync leaves the schedule unchanged.

Review each PR and **merge with a merge commit**. Squashing loses the upstream ancestry
Git uses to identify what the next sync needs to bring in.

## Run a production server on Linux

Use a checkout dedicated to the server. It needs systemd user services, Tailscale and
[vp](../../README.md#install-vp). Install vp in its default location, `~/.vite-plus/bin` or
`~/.local/share/vite-plus/bin`, then run these commands as the user who owns the projects.

```sh
./scripts/sanucode link
sn build
sn up
sn status
sn pair
```

The Linux build bundles the production server and web client. It installs dependencies exactly
as the lockfile pins them and needs the checkout and those dependencies at runtime. The user
service listens only on the machine's Tailscale IPv4 address, on port 5733. Paste the pairing
URL into **Settings → Environments → Add environment** on the Mac. Run `sn pair` again for each
additional device. From a Mac, `ssh your-host '~/.local/bin/sn pair'` also works.

The service starts at login. To start at boot and stay up after logout, enable lingering with
`loginctl enable-linger "$USER"`. Inspect logs with `journalctl --user -u sanucode.service`.
Use [Update connected machines](#update-connected-machines) for subsequent updates. Keep the
dedicated checkout and its dependencies in place. The service starts its launcher there and
keeps updated server builds under `~/.sanucode/runtime/versions`. Restarting the service
preserves the active version. To rebuild manually, stop the service with `sn down` first.
This also disables startup until you run `sn up` again.

Sanu Code uses its own `~/.sanucode` directory. Starting the service leaves an existing
`t3code.service` and its projects untouched. The desktop import above skips some thread
families. Keep the original data if you need full history.

## Work beside the chat

Files, diffs, terminals and browser pages open as tabs in a panel beside the chat. The title bar
chooses the wide side: with **Chat** the chat is wide, and with **Panel** the panel is wide and the
chat becomes the narrow column. The command palette has the same switch. Drag the line between them
to resize. Each thread remembers its wide side and width. On a narrow window the panel opens over
the chat, so there is no choice to make.

Ordinary threads in the same project folder or worktree share open file tabs. A
[workspace](../user/workspaces.md) keeps its own tabs, even when an ordinary thread uses the same
folder. Both see edits saved to disk.

With **Panel** wide, the composer shows the open file and adds a link to it to your messages.
Turn the chip off to leave the link out for that thread. The agent keeps the thread's usual
permissions.

To read a file from this device beside your work, choose **File from this device** in the panel's **+**
menu. It stays on this device unless you attach it to a message, and its tab closes when you reload the
app.

### Read and write side by side

Open a workspace file, then choose **Open reference beside file** in its toolbar. Pick a project
file or **Choose from device…**. The reference is read-only. Drag the divider to resize, or focus
it and use the arrow keys. Double-click it to reset. Narrow panels stack the files vertically.
Use **Swap files** to edit a project reference, or close the reference with its **×**.

Project references follow the folder or worktree across chats on this device. Device files stay
local and need to be picked again after a reload. Selecting text in a PDF or rendered Markdown
reference lets you **Copy as Markdown** or **Quote in chat**. The quote includes its source and,
for PDFs, the displayed page numbers. Check the reading order in multi-column PDFs. Only rendered
text is selectable. Quoting adds to the current chat draft without sending it.

With Sanu Writer open, place the cursor in your draft before selecting a passage in the reference.
Choose **Insert into draft** to add the quote there. This edits the draft and uses its usual
autosave and undo history. Clear any selection in the draft first.

Select **Save as evidence** to keep a source passage with the Markdown draft. Open **Evidence**
under the draft to return to the cited PDF page, try other numbers, or link a selected phrase
from Writer. For example, select a quote with two counts and try `A / B`. Editing an operand
only changes the calculation. A missing phrase or changed source is a reason to review the
claim. Sanu Code checks the file revision when available, not whether the source supports the
claim. Device files can only be checked while open. Quotes and links stay in this browser under
the draft’s path. Renaming the draft leaves them at the old path.

### Study a notebook

Open an `.ipynb` and use **Outline** to jump to a heading, search cell text or enter a cell number
such as `#153`. Bookmarked cells appear first. Workspace bookmarks and the last reading position
stay in this browser. Editing a cell without a stable ID can detach its bookmark.

For Python notebooks, select an environment with `ipykernel` and turn on **Practice** before
editing. Try a variation, or use **Run code cells above** to set up earlier definitions. Practice
doesn't save edits or outputs to the notebook. **The code still runs in the live kernel** and can
change variables, write files or start jobs. Inspect the code first, including cells outside the
current view. **Restore original cell** resets its displayed contents. Restart the kernel to clear
variables. Neither action undoes file changes made by code.

Practice edits survive a reload in the same tab. Copy anything you want to keep before closing
the tab. Outputs are temporary. If the lesson changes, expand the recovery notice to copy any
edits that no longer match a cell. Turn off Practice to return to normal editing and saving.
To ask about a result, quote the cell in chat. Long source and text output each keep the first
and last 6,000 characters. Images and HTML outputs stay in the notebook.

Practice also works above the 1 MiB workspace editing limit by using the full notebook preview
without rewriting the file. Larger notebooks open in Practice only. The usual preview limits
still apply, including 500 cells, 256,000 characters per source and an 8 MiB initial download
limit for remote notebooks. Execution still requires both file write and terminal access.

In Practice, turn on **Predict** to hide answers while you work through the cells. Enter a
prediction before revealing the saved output. **Missed it** adds the example to **Review**.
**Broadcasting** has six shape exercises you can try without running Python. Review schedules
stay in this browser.

### Bring feedback into chat

Use the paperclip menu to open **Sketch or compare images**. Draw on an empty canvas or load
screenshots from your computer or clipboard. In Compare, drag the divider, mark a difference
and attach a PNG to the draft. The PNG captures the current split and marks. Keep your originals
for later comparisons. An image open in the viewer has its own **Compare with another image…**
button.

In the desktop browser, pick an element and open the style controls. Drag a property label to
adjust it. Shift makes larger steps and Alt makes smaller ones. Switch between **Original** and
**Edited** to compare, then attach the proposed values to chat. The page returns to its original
styles. Applying the change to source is a separate step.

Select a passage in an assistant reply and choose **Save correction**. Record what to do instead
and how to check it. Open **Corrections** from the paperclip menu to add it to another prompt
or review and download a portable skill. Corrections stay in this browser for this project.
Nothing is installed automatically.

After agents finish delegated tasks, use **Review council replies** in the same menu. Compare
the replies with model names hidden, select the passages that matter and draft a rebuttal or
a deciding experiment. Review the prompt before sending it.

## Optional Markdown editor

For a private build, pass an absolute path to a trusted, self-contained browser ES module
that implements the [editor contract](../../apps/web/src/document-editor.d.ts).

```sh
SANU_EDITOR_PATH=/absolute/path/to/editor.js vp run dev
```

Leave the variable unset for public builds. The module runs with the app’s privileges and
ships to every client served by that build, including remote browsers. Keep the module,
build output, caches, and source maps private. No module is downloaded at runtime.

With the module bundled, supported Markdown files up to 128 KiB open in **Sanu Writer** by
default. You can still read, select and quote passages in a read-only file. If your bundled
editor predates read-only support, update Sanu Writer to use it for these files.

Choose **T3 Viewer** under **Settings → General → File viewer → Markdown editor**
to use source and rendered preview by default. The file toolbar switches editors for the
current file. Explicit previews and unsupported documents open in T3 Viewer.

In Sanu Writer, switch between **Rendered** and **Markdown** in its toolbar. Line links open the
Markdown at that line. Switching views keeps the passage you are reading. **Go to line**, and
`603G` or `:603` in Vim mode, use the line numbers of the Markdown file. Older editor bundles
start at the top instead and have no **Go to line**. Update Sanu Writer to get both.

Formatting can normalize edited Markdown. Saving uses the file’s existing environment and
permissions.

Select prose in Writer and choose **Quote**. Add an optional comment or dictate one. **Save**
(Enter) adds the passage and comment to your draft and keeps you in Writer so you can quote
more passages. Shift+Enter adds a line. **Send** (⌘+Enter or Ctrl+Enter) submits the entire
chat draft, including earlier quotes and attachments. When Writer fills the window, choose
**Show chat** on the confirmation to see the conversation.

To propose a revision, type a comment and choose **Request an edit**. Review the prompt and
send it with the generated code fence instructions. A matching reply opens a change for review
in Writer. If the original passage moved or changed,
check the selection before accepting. Reloading the app clears pending review requests.

**Document chat** sends the current document, selection, optional additional context,
instruction, and up to six previous exchanges to the chat completions URL you enter.
Use an OpenAI-compatible endpoint that permits requests from your app’s origin. HTTPS
and local loopback HTTP are supported. Loopback refers to the client machine. The client
sends no credentials and follows no redirects. The model gets no workspace tools. Use
**Quote selection in composer** to bring a passage into your regular coding thread instead.
