# Support

Support for FlightDirector happens in this repository, on GitHub.

## Where to ask

| You have | Go to |
|----------|-------|
| A question, or something you are not sure is a bug | [Discussions](https://github.com/TMHSDigital/FlightDirector/discussions) |
| A bug: the app did something wrong, crashed, or lost something | [Issues](https://github.com/TMHSDigital/FlightDirector/issues/new/choose), with the bug report form |
| An idea or a request | [Issues](https://github.com/TMHSDigital/FlightDirector/issues/new/choose), with the feature request form |

Search the open and closed issues first: someone may have reported it already.

Before asking, the guide in the app (the **?** at the bottom of the sidebar, or `F1`) and the [README](README.md) answer most questions about flights, launches, missions, and hotkeys.

## What to expect

Support is best effort. There is no guaranteed response time, and no promise that a request will be built. Reports with clear steps and a diagnostics report are the ones that get fixed first.

## What to include in a bug report

- **The FlightDirector version**: beside **Settings** at the bottom of the sidebar.
- **Your Windows build**: run `winver`, or copy it from the diagnostics report.
- **Your Claude Code version**: the output of this command.

  ```powershell
  claude --version
  ```

- **The steps**: what you did, what you expected, and what happened instead.
- **The diagnostics report**: in the app, open **Settings**, and under **Logs** click **Copy diagnostics**. It puts a short report on the clipboard: versions, which tools were found, counts, the last daemon errors, and, with detailed logging on (Settings, Logs), the newest events of the trace. Paste it into the report.

Paste the diagnostics report, not the raw logs. `daemon.log` holds folder paths and repo names. The diagnostics report is made for sharing: folder paths, repo, branch, flight, and mission names, paired phones and tailnet logins, and tokens are replaced by placeholders. Read it before you post it all the same.

A screenshot helps when the problem is something you see. Check that it shows nothing you would not share.

## Security problems

Do not post the details of a security problem in a public issue or discussion. [SECURITY.md](SECURITY.md) says how to report one privately and what to include.
