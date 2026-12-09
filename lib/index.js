/**
 * dsh-members — QQ 群成员 / 人名对照表
 *
 * 背景：QQ 群消息里 AI 看到的是 `[昵称 (senderId)]`，senderId 是"群成员 openid"。
 * 同一个人在**不同群**里的群成员 openid 不一样，所以不能简单地 openid ↔ 人 一一对应，
 * 要按 (scope, groupOpenid, openid) 三元组记别名，再把别名归到同一个人名下。
 *
 * 数据文件（默认 ~/fatfish/members.json）：
 * {
 *   version: 1,
 *   groups: { "<群openid>": { name, note } },
 *   people: { "<人名>": { name, note, aliases: [
 *       { scope: "group", groupOpenid: "<群openid>", openid: "<群成员openid>", nickname: "<群里显示名>" },
 *       { scope: "c2c", openid: "<私聊openid>" }
 *   ] } }
 * }
 *
 * 工具：member_register / member_whois / member_list / group_register
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'dsh-members';
export const inject = ['tools'];

export const Config = z.object({
  dataPath: z.string().default('~/fatfish/members.json'),
});

/** 只展开开头的 ~/；其余路径原样返回。 */
function expandHome(p) {
  const value = String(p ?? '');
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}

const SCOPES = ['group', 'c2c'];

function emptyDb() {
  return { version: 1, groups: {}, people: {} };
}

function loadDb(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      version: 1,
      groups: raw.groups && typeof raw.groups === 'object' ? raw.groups : {},
      people: raw.people && typeof raw.people === 'object' ? raw.people : {},
    };
  } catch {
    return emptyDb();
  }
}

function saveDb(file, db) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(db, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

function aliasLabel(alias) {
  if (alias.scope === 'c2c') return `私聊 ${alias.openid}`;
  return `群 ${alias.groupOpenid} → ${alias.nickname || alias.openid}（${alias.openid}）`;
}

function findPerson(db, alias) {
  for (const [name, person] of Object.entries(db.people)) {
    for (const a of person.aliases ?? []) {
      if (a.openid !== alias.openid) continue;
      if (a.scope !== alias.scope) continue;
      if (alias.scope === 'group' && a.groupOpenid !== alias.groupOpenid) continue;
      return name;
    }
  }
  return null;
}

/** 只按 openid 找（不区分群），用于「这个 id 是谁」的兜底查询 */
function findPersonsByOpenid(db, openid) {
  const out = [];
  for (const [name, person] of Object.entries(db.people)) {
    for (const a of person.aliases ?? []) {
      if (a.openid === openid) out.push({ name, alias: a });
    }
  }
  return out;
}

function summarizePerson(db, name, person) {
  const lines = [`**${name}**${person.note ? ` — ${person.note}` : ''}`];
  for (const a of person.aliases ?? []) {
    const group = a.scope === 'group' ? db.groups[a.groupOpenid]?.name : null;
    lines.push(`  - ${aliasLabel(a)}${group ? `｜群名：${group}` : ''}`);
  }
  if (!person.aliases?.length) lines.push('  - （还没有登记任何 openid）');
  return lines.join('\n');
}

export function apply(ctx, config) {
  const cfg = { ...config, dataPath: expandHome(config.dataPath) };
  const logger = ctx.logger ?? console;

  function readDb() {
    return loadDb(cfg.dataPath);
  }

  function writeDb(db) {
    saveDb(cfg.dataPath, db);
  }

  ctx.tools.register(
    defineTool({
      name: 'member_register',
      description:
        'Register or update one alias of a person: bind a QQ openid (group member openid, or c2c openid) to a human name. The same person in different groups has different member openids — register one alias per group. Creates the person when the name is new.',
      parameters: {
        name: { type: 'string', required: true, description: 'Person name used in conversation, e.g. "Anri".' },
        openid: { type: 'string', required: true, description: 'QQ openid: group member openid, or c2c openid.' },
        scope: { type: 'string', description: 'Where the openid comes from: "group" (default) or "c2c".' },
        groupOpenid: { type: 'string', description: 'Required when scope is group: the QQ group openid this member openid belongs to.' },
        nickname: { type: 'string', description: 'Display name that QQ shows in that group.' },
        note: { type: 'string', description: 'Free-form note about the person, e.g. how to address them.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
            person: { type: 'string', required: true },
            added: { type: 'boolean', required: true },
            aliases: { type: 'number', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const name = String(args.name ?? '').trim();
        const openid = String(args.openid ?? '').trim();
        if (!name) throw new Error('name 不能为空');
        if (!openid) throw new Error('openid 不能为空');
        const scope = String(args.scope ?? 'group').trim();
        if (!SCOPES.includes(scope)) throw new Error(`scope 只能是 ${SCOPES.join(' / ')}`);
        const groupOpenid = String(args.groupOpenid ?? '').trim();
        if (scope === 'group' && !groupOpenid) throw new Error('scope=group 时必须给 groupOpenid');

        const db = readDb();
        const owner = findPerson(db, { scope, openid, groupOpenid });
        if (owner && owner !== name) {
          throw new Error(`这个 openid 已经登记在「${owner}」名下，要先改那边再绑`);
        }
        const person = db.people[name] ?? { name, note: '', aliases: [] };
        person.name = name;
        if (args.note !== undefined) person.note = String(args.note);
        person.aliases = person.aliases ?? [];

        const alias = { scope, openid };
        if (scope === 'group') {
          alias.groupOpenid = groupOpenid;
          if (args.nickname) alias.nickname = String(args.nickname);
        }
        const existing = person.aliases.find(
          (a) =>
            a.openid === alias.openid &&
            a.scope === alias.scope &&
            (scope !== 'group' || a.groupOpenid === alias.groupOpenid),
        );
        const added = !existing;
        if (existing) {
          if (args.nickname) existing.nickname = String(args.nickname);
        } else {
          person.aliases.push(alias);
        }
        db.people[name] = person;
        writeDb(db);

        logger.info?.(`member ${added ? 'added' : 'updated'}: ${name} ${scope} ${openid}`);
        return {
          text: `${added ? '登记了' : '更新了'} ${name}：${aliasLabel(alias)}`,
          person: name,
          added,
          aliases: person.aliases.length,
        };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'member_whois',
      description:
        'Look up who an openid belongs to. Give groupOpenid for group member openids (they differ per group); omit it to search across all groups.',
      parameters: {
        openid: { type: 'string', required: true, description: 'QQ openid to look up.' },
        groupOpenid: { type: 'string', description: 'The group this member openid belongs to.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
            found: { type: 'boolean', required: true },
            person: { type: 'string' },
            note: { type: 'string' },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const openid = String(args.openid ?? '').trim();
        if (!openid) throw new Error('openid 不能为空');
        const groupOpenid = String(args.groupOpenid ?? '').trim();
        const db = readDb();

        if (groupOpenid) {
          const exact = findPerson(db, { scope: 'group', openid, groupOpenid });
          if (exact) {
            const person = db.people[exact];
            const group = db.groups[groupOpenid]?.name;
            return {
              text: `是 **${exact}**${person.note ? `（${person.note}）` : ''}${group ? `，群：${group}` : ''}`,
              found: true,
              person: exact,
              note: person.note ?? '',
            };
          }
        }

        const hits = findPersonsByOpenid(db, openid);
        if (!hits.length) {
          return {
            text: `没登记过这个 openid：${openid}${groupOpenid ? `（群 ${groupOpenid}）` : ''}`,
            found: false,
          };
        }
        const lines = hits.map((h) => {
          const group = h.alias.scope === 'group' ? db.groups[h.alias.groupOpenid]?.name : null;
          return `- ${h.name}：${aliasLabel(h.alias)}${group ? `｜群名：${group}` : ''}`;
        });
        return {
          text: `openid ${openid} 对应：\n${lines.join('\n')}`,
          found: true,
          person: hits[0].name,
          note: db.people[hits[0].name]?.note ?? '',
        };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'member_list',
      description:
        'List registered people and their openid aliases. With groupOpenid, only people who have an alias in that group are shown (with their in-group nickname).',
      parameters: {
        groupOpenid: { type: 'string', description: 'Only list members of this group.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
            count: { type: 'number', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const groupOpenid = String(args.groupOpenid ?? '').trim();
        const db = readDb();
        const names = Object.keys(db.people).sort();
        const picked = [];
        for (const name of names) {
          const person = db.people[name];
          if (!groupOpenid) {
            picked.push([name, person]);
            continue;
          }
          const aliases = (person.aliases ?? []).filter((a) => a.scope === 'group' && a.groupOpenid === groupOpenid);
          if (aliases.length) picked.push([name, { ...person, aliases }]);
        }
        if (!picked.length) {
          return { text: groupOpenid ? `群 ${groupOpenid} 还没登记任何人` : '对照表还是空的', count: 0 };
        }
        const header = groupOpenid
          ? `群 ${db.groups[groupOpenid]?.name ?? groupOpenid} 里的 ${picked.length} 个人：`
          : `共 ${picked.length} 个人：`;
        const lines = [header];
        for (const [name, person] of picked) lines.push('', summarizePerson(db, name, person));
        if (!groupOpenid) {
          const groups = Object.entries(db.groups);
          if (groups.length) {
            lines.push('', `已登记 ${groups.length} 个群：`);
            for (const [openid, g] of groups) lines.push(`- ${g.name ?? '未命名'}（${openid}）${g.note ? ` — ${g.note}` : ''}`);
          }
        }
        return { text: lines.join('\n'), count: picked.length };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'member_rename',
      description:
        'Rename a registered person, keeping all their openid aliases. If the target name already exists the two are merged.',
      parameters: {
        from: { type: 'string', required: true, description: 'Current registered name.' },
        to: { type: 'string', required: true, description: 'New name to use in conversation.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
            person: { type: 'string', required: true },
            aliases: { type: 'number', required: true },
            merged: { type: 'boolean', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const from = String(args.from ?? '').trim();
        const to = String(args.to ?? '').trim();
        if (!from || !to) throw new Error('from 和 to 都不能为空');
        const db = readDb();
        const person = db.people[from];
        if (!person) throw new Error(`没有「${from}」这个人`);
        if (from === to) {
          return { text: `「${to}」本来就叫这个`, person: to, aliases: person.aliases?.length ?? 0, merged: false };
        }
        const target = db.people[to];
        if (target) {
          target.aliases = target.aliases ?? [];
          let moved = 0;
          for (const a of person.aliases ?? []) {
            const dup = target.aliases.some(
              (x) =>
                x.openid === a.openid &&
                x.scope === a.scope &&
                (a.scope !== 'group' || x.groupOpenid === a.groupOpenid),
            );
            if (!dup) {
              target.aliases.push(a);
              moved += 1;
            }
          }
          if (!target.note && person.note) target.note = person.note;
          delete db.people[from];
          writeDb(db);
          return {
            text: `把「${from}」合并进「${to}」，搬过去 ${moved} 个别名，现在共 ${target.aliases.length} 个`,
            person: to,
            aliases: target.aliases.length,
            merged: true,
          };
        }
        delete db.people[from];
        person.name = to;
        db.people[to] = person;
        writeDb(db);
        logger.info?.(`member renamed: ${from} -> ${to}`);
        return {
          text: `「${from}」改名为「${to}」，${person.aliases?.length ?? 0} 个别名都跟着`,
          person: to,
          aliases: person.aliases?.length ?? 0,
          merged: false,
        };
      },
    }),
  );

  ctx.tools.register(
    defineTool({
      name: 'group_register',
      description: 'Register or rename a QQ group openid so lists and lookups can show a human-readable group name.',
      parameters: {
        groupOpenid: { type: 'string', required: true, description: 'QQ group openid.' },
        name: { type: 'string', description: 'Human-readable group name.' },
        note: { type: 'string', description: 'Free-form note about the group.' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: { type: 'string', required: true },
            groupOpenid: { type: 'string', required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: value.text }],
      },
      async execute(args) {
        const groupOpenid = String(args.groupOpenid ?? '').trim();
        if (!groupOpenid) throw new Error('groupOpenid 不能为空');
        const db = readDb();
        const group = db.groups[groupOpenid] ?? {};
        if (args.name !== undefined) group.name = String(args.name);
        if (args.note !== undefined) group.note = String(args.note);
        db.groups[groupOpenid] = group;
        writeDb(db);
        return { text: `群已登记：${group.name ?? '未命名'}（${groupOpenid}）`, groupOpenid };
      },
    }),
  );

  logger.info?.(`members registry ready: ${cfg.dataPath}`);
}
