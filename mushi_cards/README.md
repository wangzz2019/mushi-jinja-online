# 蟲神器卡片数据库

来源： https://bsymntn.com/cardlist

本次抓取结果：
- 卡包：31 个
- 去重卡片：559 张
- 图片：559 张 PNG
- 数据库：`cards.sqlite3`
- JSON：`cards.json`
- CSV：`cards.csv`

SQLite 表名：`cards`

主要字段：
`card_id`, `card_no`, `card_no_all`, `name`, `name_ruby`, `card_type`, `color`, `cost`, `hp`, `skill1_name`, `skill1_damage`, `skill1_text`, `skill2_name`, `skill2_damage`, `skill2_text`, `spell_name`, `spell_text`, `description`, `illustrator`, `records_json`, `image_url`, `image_path`, `source_url`

图片文件位于 `images/{card_id}.png`。

请在公开发布或商业使用前确认官方图片和卡片文字的使用许可。
