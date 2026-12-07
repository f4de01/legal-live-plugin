# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | `needs-triage`       | Maintainer needs to evaluate this issue  |
| `needs-info`               | `needs-info`         | Waiting on reporter for more information |
| `ready-for-agent`          | `ready-for-agent`    | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |
| `bug`                      | `bug`                | Category: something is broken            |
| `enhancement`              | `enhancement`        | Category: new feature or improvement     |

When a skill mentions a role (e.g. "apply the AFK-ready triage label"), use the corresponding label string from this table.

Edit the "Label in our tracker" column to match whatever vocabulary you actually use.

## 人工验收拆成子票

`ready-for-agent` 的票，验收里只能放代理在本机做得到的条目。需要真实凭据、律师的 Mac、或律师本人判断的验收，分诊时拆成一张 `ready-for-human` 子票，挂在原票下面。原票做完就照 CLAUDE.md 合并、关票，不等子票。

实现中途才发现这种条目时，代理自己开子票，把条目连同要确认的事项移过去，然后照常合并、关票。

`ready-for-human` 票开工前，先向人确认票里写的前提：已买的账号、已有的设备、要花的钱。确认后再写步骤。#79 写着「开发者账号已买」，其实没买，照它写的步骤全部作废。

## 补覆盖的测试写明「（回归保护）」

验收里要的新测试，如果它要证明的行为改动前就成立（只是以前没测到），在验收条目里写明这条测试名要带「（回归保护）」。实现的代理照写，`npm run tests:on-base` 一次通过，不用等它报出来再补（见 CODING_STANDARDS.md「新测试要证明新行为」）。#41 的「stop() 后不补静音」就是这种。
