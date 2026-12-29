# 蟲神器卡片数据库

卡表来源为 [蟲神器ゲート](https://bsymntn.com/cardlist)。

当前收录 31 个卡包。按 `card_id` 去重后共 565 张，包含 423 张虫、80 张术和 62 张强化卡。服务器和组牌页面使用 `cards.json`，另有相同内容的 `cards.sqlite3` 和 `cards.csv`。

SQLite 表名为 `cards`。

## 主要字段

`card_id`, `card_no`, `card_no_all`, `name`, `name_ruby`, `card_type`, `color`, `cost`, `hp`, `skill1_name`, `skill1_damage`, `skill1_text`, `skill2_name`, `skill2_damage`, `skill2_text`, `spell_name`, `spell_text`, `description`, `illustrator`, `records_json`, `image_url`, `image_path`, `source_url`

图片文件位于 `images/{card_id}.png`。仓库只跟踪部分卡图。第一弹的 122、125、126、128、130 号卡使用用户提供的图片，由 WebP 无损转为 PNG，保留 300 × 422 像素的原始尺寸。这五张卡的 `image_url` 与 `image_path` 均指向项目内图片。`illustrator` 记录原版印刷卡的画师。

## 更新和校验

日常游玩只需要 Node.js。以下命令供维护者在仓库根目录使用，需要 Python 3。

- `python3 scrape_cards.py --index-only` 只读检查卡包分页和本地卡片 ID。
- `python3 scrape_cards.py` 查询详情并更新三份数据和统计信息。脚本保留这五张卡的本地效果说明，不下载或替换卡图。
- `python3 -m unittest discover -s test -p 'test_scrape_cards.py'` 使用离线样例测试分页和数据导出。

每页最多读取 100 张。第一弹补充包共 106 张，第二页的 6 张也必须收齐。页码、数量或详情异常，或已有卡片从目录消失时，脚本会停止，保留原数据库。

请在公开发布或商业使用前确认官方图片和卡片文字的使用许可。
