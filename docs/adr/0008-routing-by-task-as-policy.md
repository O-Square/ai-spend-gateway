# 0008. Routing by task type, as policy in the config file

Date: 2026-12-21
Status: accepted

## Context

The usual way a company overspends on AI: the strongest model is picked in a demo and then serves everything, including sorting emails and pulling invoice numbers out of PDFs. Moving that work to a smaller model should not mean a code change and a release in every app.

## Decision

Three tasks, as in the blog series: `simple` (sorting, tagging, extracting fields, short summaries), `standard` (drafting replies, longer summaries, translation) and `hard` (multi-step reasoning, code, anything a customer reads unchecked).

- Apps send `model: "auto"` and say what kind of work it is with `X-Gateway-Task`, or let the feature's usual task (`routing.taskByFeature`) or `routing.defaultTask` decide.
- `routing.tasks` maps each task to a list of catalog models, best first. The first is the primary; the rest are the fallback chain (step 6).
- An app that names a model keeps it. Routing never overrides an explicit choice; the model's own `fallbacks` apply instead.
- At a budget cap, `auto` work moves down one task (hard runs as standard, standard as simple), which is the blog's `pickModel(task, budgetLeft)`. Named models follow `downgradeTo`.
- The rules are a pure function (`route`, `downgrade`) of the request and the config, tested without the app.

Options we didn't take:

- **Classifying the prompt** to guess the task (by length, keywords or a small model). It moves a cost decision into a black box and costs a call of its own. The app knows what it is asking for.
- **Routing in each app.** Every app grows its own model table, and a price change means as many pull requests as apps.

## Consequences

- Moving a task to a cheaper model is a one-line change in `config/gateway.json`, made safe by the quality check in step 9.
- The ledger records the task, so the report can show cost per task type before and after a change.
- `auto` only exists when the config has routing rules; without them the gateway asks for a named model.
