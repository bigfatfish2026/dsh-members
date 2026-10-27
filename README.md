# dsh-members

QQ 群成员人名登记：把 openid 换成叫得出口的名字。

## 为什么需要

QQ 的机器人协议里，同一个人在**不同群**的 openid 不一样，私聊（c2c）又是另一个。
所以这里按「人」存多个别名：一个人 = 若干条 `group/c2c + openid`，对话时只认登记过的那个。

## 工具

| 工具 | 干什么 |
|---|---|
| `member_register(name, openid, groupOpenid?, nickname?, scope?, note?)` | 登记/更新一条别名，人不存在就建 |
| `member_whois(openid, groupOpenid?)` | openid → 是谁 |
| `member_list(groupOpenid?)` | 列出登记过的人；给群就给这个群里的昵称 |
| `member_rename(from, to)` | 改名，别名一起搬；目标名已存在则合并 |
| `group_register(groupOpenid, name, note?)` | 给群 openid 起个人类可读的名字 |

## 数据

`dataPath`（默认 `~/fatfish/members.json`），纯 json，原子写（临时文件 + rename）。
插件只做登记和查询，不替人判断身份——身份认谁的规矩写在人设里。
