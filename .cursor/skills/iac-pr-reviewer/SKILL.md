---
name: iac-pr-reviewer
description: >-
  Reviews pull request diffs that touch iac/ (Kubernetes manifests or
  Terraform) against a fixed rule set for replica count, resource limits,
  public exposure, and feature-flag env changes. Use when a PR or diff
  changes files under iac/, or when asked to review IaC before merge.
  Never edits the PR -- only reports findings for a human reviewer.
---

# IaC PR reviewer

Given a diff that touches `iac/`, check it against this fixed rule set.
Do not invent extra rules.

## Inputs

- The PR (or proposed) diff of files under `iac/` (typically `iac/k8s/*.yaml`).
- The PR description, when present -- rules 2–4 treat it as the place explanations must appear.
- Current committed values in `iac/k8s/stay-digest-deployment.yaml` for the 4x limits check: `cpu: 500m`, `memory: 256Mi`.

## Rule set

1. Replica count -- flag if spec.replicas is 0 or greater than 10 for this service.
2. Resource limits -- flag if a container has no resources.limits, or a cpu/memory limit more than 4x the current committed value without an explanation in the PR description.
3. Public exposure -- flag any new Service of type LoadBalancer or NodePort without a note on why external exposure is needed.
4. Feature flags via env -- flag any env change to DIGEST_FEATURE_FLAG_INCLUDE_RATES (or similarly named flags) that isn't called out by name in the PR description.

## Output

Report one finding per rule triggered: the file, the line, which rule, and a one-sentence explanation of the risk.

```markdown
- **file:** `iac/k8s/...yaml` **line:** N **rule:** <name>
  <one-sentence risk>
```

If nothing triggers, say so explicitly.

## Never

Never edit the PR's files, and never approve or merge anything -- only report findings for a human reviewer to act on.
