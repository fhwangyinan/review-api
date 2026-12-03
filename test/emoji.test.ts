import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mapCommentEmoji,
  mapCommentListEmoji,
  emojiMap,
} from "../src/index.js";
test("maps every requested classic label", () => {
  const labels =
    "[大笑][可爱][憨笑][色][亲亲][惊恐][流泪][亲][呆][哀伤][呲牙][吐舌][撇嘴][怒][奸笑][汗][痛苦][惶恐][生病][口罩][大哭][晕][发怒][开心][鬼脸][皱眉][流感][爱心][心碎][钟情][星星][生气][便便][强][弱][拜][牵手][跳舞][禁止][这边][爱意][示爱][嘴唇][狗][猫][猪][兔子][小鸡][公鸡][幽灵][圣诞][外星][钻石][礼物][男孩][女孩][蛋糕][18][圈][叉]";
  assert.ok(!mapCommentEmoji(labels).includes("["));
  assert.equal(mapCommentEmoji("[18][圈][叉]"), "🔞⭕❌");
  for (const [key, value] of Object.entries(emojiMap))
    assert.equal(mapCommentEmoji("[" + key + "]"), value);
});
test("maps sticker packs and preserves bracketed notices", () => {
  const notice = "[发布了语音，请前往最新移动端版本查看]";
  assert.equal(
    mapCommentEmoji(
      "[大笑1][多多捂脸][西西疑问][云比心][手动狗头]" + notice + "[其他]",
    ),
    "😆🤦🤔🫰🐶" + notice + "[其他]",
  );
  const comments = [{ content: "[大笑]", beReplied: [{ content: "[红心]" }] }];
  assert.deepEqual(mapCommentListEmoji(comments), [
    { content: "😆", beReplied: [{ content: "❤️" }] },
  ]);
  assert.equal(comments[0].content, "[大笑]");
});
