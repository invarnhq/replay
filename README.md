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
| `cli-version` | no | `0.9.474` | The version of the Invarn CLI (`@invarn/cli`) to run. |
| `module` | no | `:app`, or the one the Gradle settings name | The app's Gradle module. |
| `variant` | no | The project's capture variant, set in Invarn | The build variant to build. It must be debuggable. |
| `dir` | no | The repository root | The Gradle build's directory, when it is not the repository root. |
| `java-version` | no | `17` | The Java version your Gradle build runs on. |
| `gradle-cache` | no | `false` | `true` restores the Gradle cache a warm run saved, before the app is built. See [Faster builds](#faster-builds-optional). |
| `warm` | no | `false` | `true` makes a warm run: it builds the app and saves the Gradle cache, and replays nothing. It turns `gradle-cache` on. |

## Faster builds (optional)

Building the app is the longest part of a run. You can keep a Gradle cache, so pull requests start from the
dependencies and build outputs of your default branch instead of building from scratch. It is off unless you turn it
on, and it takes two changes:

1. Add `gradle-cache: true` to the pull request workflow above. Pull requests then restore the cache before they build.
   They never save it.

   ```yaml
         - uses: invarnhq/replay@v1
           with:
             project: acme/login
             token: ${{ secrets.INVARN_TOKEN }}
             gradle-cache: true
   ```

2. Add a warm workflow, `.github/workflows/invarn-warm.yml`, that runs on pushes to your default branch. It builds the
   app and saves the cache; it replays nothing.

   ```yaml
   name: Invarn warm
   on:
     push:
       branches: [main]
   jobs:
     warm:
       runs-on: ubuntu-latest
       steps:
         - uses: actions/checkout@v4
         - uses: invarnhq/replay@v1
           with:
             project: acme/login
             token: ${{ secrets.INVARN_TOKEN }}
             warm: true
   ```

   Use the same `module`, `variant`, `dir` and `java-version` as in the pull request workflow, and replace `main` with
   your default branch. A warm run on another branch saves a cache that only that branch and pull requests into it can
   use; its log says so.

**Both workflows must run the same `cli-version`.** A cache is kept per CLI version and per hash of your Gradle build
files, because an app built by another CLI version is built differently. If the pull request workflow sets
`cli-version: 0.9.474` and the warm workflow sets a different one, or sets none and so runs the action's default,
pull requests never find the cache and build from scratch every time. The simplest way is to leave `cli-version` unset
in both, as in the examples above: both then run the action's default and move to a new version together. If you set
it, set the same value in both.

A pull request that finds no cache at all for its CLI version says so with a warning on the run, after the build: the
warm workflow runs another `cli-version`, no warm run has finished yet with this one (a push to the default branch
fixes it), or GitHub removed the cache after 7 days unused. Changed build files alone never cause it: a pull request
then starts from the last cache of the same CLI version. A warm run says which CLI version it saved the cache for.

What it costs:

- Each saved cache is about 1.3 to 2 GB, and counts against your repository's 10 GB of GitHub Actions cache, shared
  with any other caches your workflows keep. GitHub removes the oldest caches when the 10 GB is full.
- Each warm run takes as long as a build. A new cache is saved only when your Gradle build files or the CLI version
  changed; otherwise the warm run says the cache is already saved.
- GitHub removes a cache nobody used for 7 days. If the warm workflow stops running and pull requests are quiet for a
  week, the next pull request builds from scratch again.
- A new `cli-version` starts a new cache: the warm workflow saves it on its next run.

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
