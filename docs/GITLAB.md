# Review merge requests on GitLab

Rigour reviews each merge request in your own GitLab pipeline and comments on it: a few threads on the lines it is about,
and one summary note that is edited in place on every push.

> The comments and the generated jobs are tested against a stand-in for GitLab, not yet against a live server. Try it on
> one project first, without `--enforce`.

## Set it up

1. Write the jobs and commit them:

   ```bash
   rigour setup --gitlab                      # .gitlab/rigour.yml, and a .gitlab-ci.yml that includes it
   rigour setup --gitlab --enforce            # the review fails the pipeline on FAIL or ERROR
   rigour setup --gitlab --reviewer claude    # run the full reviewer (docs/REVIEWER.md)
   ```

   A `.gitlab-ci.yml` you already have is never changed: setup prints the lines to add. GitLab needs a rule for
   merge request pipelines in that file itself, not only in an included one.

2. Create a [project access token](https://docs.gitlab.com/user/project/settings/project_access_tokens/) with the `api`
   scope and the Developer role. GitLab's own job token can only read notes, so it cannot comment.

3. Add it in **Settings > CI/CD > Variables** as `RIGOUR_GITLAB_TOKEN`: masked, not protected (a protected variable is
   given only to pipelines between protected branches), with its **environment scope set to `rigour`**.

4. For a model, add its key as a masked variable too: `RIGOUR_API_KEY` for one pass, or with `--reviewer claude`
   `CLAUDE_CODE_OAUTH_TOKEN` (a Claude plan's token, from `claude setup-token`) or `ANTHROPIC_API_KEY`. Without one, the
   deterministic checks run alone.

## The two jobs

| Job | What it does | What it holds |
| --- | --- | --- |
| `rigour-review` | Installs the pinned Rigour outside the checkout, reviews against the target branch, prints what it found and keeps the report as an artifact. With `--enforce` it fails on anything but `PASS`. | The model's key |
| `rigour-post` | Comments from the report. It checks out no code, and runs also when the review failed the pipeline. | `RIGOUR_GITLAB_TOKEN` |

The judge reads text and code a merge request's author wrote, which may try to steer it, so the job that runs it should
not hold a token that can write. GitLab gives a job every project variable except those scoped to another environment,
which is why the token's scope matters: only `rigour-post` names the `rigour` environment, and it creates no deployment.

Both install Rigour from the public npm registry with every `.npmrc` ignored, check its registry signatures, and run no
install script. Nothing from the merge request is installed, so typed checks that read `node_modules` do not run.

## What it posts

- At most two threads a push, the most severe first, each posted once. A finding on a line the merge request's diff does
  not show stays in the summary.
- When a finding is gone, Rigour answers its thread and resolves it. One a person wrote in is answered and left open for
  them. The same rules as [on GitHub](./CI.md#when-a-finding-is-fixed) decide what "gone" means.
- Rigour recognises its comments by the token's own user. Change the token and earlier comments are no longer its own.
- A comment never runs a GitLab quick action or notifies anyone, whatever a finding quotes.

## What it cannot promise

- **The full reviewer sees the code, not the merge request.** It reads descriptions and people's reviews from GitHub only, so
  the job runs it with `--blind`: no description, and no earlier review to follow up on.
- **Anyone who can push a branch can change the pipeline that judges it.** GitLab runs the merge request's own
  `.gitlab-ci.yml`, so its author can also name the `rigour` environment and read the token. `CODEOWNERS` does not
  stop that, since the pipeline runs before the merge. To close it, keep the pipeline where that author can't edit it: put
  `.gitlab-ci.yml` and `.gitlab/rigour.yml` in a second project that only maintainers can write to, and name it under
  **Settings > CI/CD > General pipelines > CI/CD configuration file**, as `.gitlab-ci.yml@group/pipelines`
  ([GitLab's page](https://docs.gitlab.com/ci/pipelines/settings/)). Otherwise, set the token and the model's key only in a
  project whose developers you would trust with them.
- **A fork's merge request** runs in the fork's own project, without your variables: the deterministic checks run, the
  log says what they found, and nothing is posted.
- Not on GitLab yet: learning from merge request comments (`rigour learn-reviews`) and the team's lessons in the review,
  reading only what a push added, `/rigour review`, and the judge reading the merge request's description.

## When something is wrong

| What you see | Why |
| --- | --- |
| No Rigour job in the pipeline | `.gitlab-ci.yml` has no rule for `merge_request_event`, or no `test` stage: add one, or change `stage` in `.gitlab/rigour.yml`. |
| `No RIGOUR_GITLAB_TOKEN in this pipeline` | A fork, a protected variable on an unprotected branch, or an environment scope other than `rigour`. |
| `GitLab refused RIGOUR_GITLAB_TOKEN` | The token expired, or has no `api` scope. |
| `Posted 0 inline comment(s)` with findings | None is on a line of the diff, or a newer push replaced the one reviewed. |
