# Invarn replay

A GitHub Action that replays your saved Invarn flows on every pull request, on an Android emulator in your own
GitHub Actions runner.

On each pull request it:

1. Asks Invarn which flows this pull request replays: the suites set to run on pull requests into its target branch,
   plus anything picked for the pull request in Invarn. When there is nothing to replay, it stops there.
2. Builds your app for capture. The Android emulator downloads in the background meanwhile.
3. Boots an Android emulator on the runner.
4. Replays the flows and reports the result on the pull request as the **Invarn replay** check.

Your workflow file never changes when suites, rules or picks change in Invarn.

## Setup

1. In Invarn, create a team token.
2. In your GitHub repository, open **Settings → Secrets and variables → Actions → New repository secret**. Name it
   `INVARN_TOKEN` and paste the token.
3. Add `.github/workflows/invarn-replay.yml`:

```yaml
name: Invarn replay
on: pull_request
jobs:
  replay:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: invarnhq/replay@v1
        with:
          project: acme/login
          token: ${{ secrets.INVARN_TOKEN }}
```

Replace `acme/login` with your repository's `owner/name`.

## Inputs

| Input | Required | Default | What it is |
|---|---|---|---|
| `project` | yes | | The Invarn project, written as the GitHub repository's `owner/name`. |
| `token` | yes | | An Invarn team token. Pass it from a secret: `${{ secrets.INVARN_TOKEN }}`. |
| `cli-version` | no | `0.9.468` | The version of the Invarn CLI (`@invarn/cli`) to run. |
| `module` | no | `:app`, or the one the Gradle settings name | The app's Gradle module. |
| `variant` | no | The project's capture variant, set in Invarn | The build variant to build. It must be debuggable. |
| `dir` | no | The repository root | The Gradle build's directory, when it is not the repository root. |
| `java-version` | no | `17` | The Java version your Gradle build runs on. |

## Outputs

| Output | What it is |
|---|---|
| `replay` | `true` when the pull request had flows to replay on Android. |
| `result` | `passed`, `failed` or `neutral` when flows were replayed; empty otherwise. |

## When the job turns red, and when it stays green

The job turns red when:

- A flow failed. The **Invarn replay** check lists the flow and the step it failed on.
- Your app's build failed.
- The setup needs fixing. The job's log says what to fix:
  - Invarn does not know the project.
  - Invarn refused the `INVARN_TOKEN`, for example because the token is wrong or cannot reach this project.
  - The app could not be built for capture, for example because the variant is not debuggable.
  - Invarn's answer could not be read.

The job stays green when:

- Nothing was judged, for example because the emulator was not ready. The check is neutral and says why.
- There is nothing to replay. The check is neutral.
- The pull request's flows were all recorded on iOS. The log says so in one line.
- The pull request comes from a fork. Forks get no secrets, so nothing is replayed, and a warning says so.

## Requirements

- Runs on `ubuntu-latest` (the emulator needs KVM and the Android SDK that GitHub's Ubuntu runners carry).
- Android apps only, for now. For an iOS project it says so in one line, and the job stays green.
- The action sets up Node.js 22 and the Java version above for the rest of the job.
- The token is passed to the Invarn CLI through its environment and is never printed.

## Development

The step scripts are in `scripts/`. Their tests run the scripts against a stand-in for the CLI:

```sh
node --test test/scripts.test.mjs
```

## License

MIT. See [LICENSE](LICENSE).
