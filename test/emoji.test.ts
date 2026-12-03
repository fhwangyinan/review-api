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

test("maps the complete requested common, sticker and slang label batch", () => {
  const labels =
    "[微笑][哈哈][喜欢][委屈][飞吻][笑哭][泪目][害羞][做鬼脸][装酷][惊慌][叹气][怒了][坏笑][提问][旺柴][黑人问号][好听][抱抱][伤心][赞][祈祷][加油][蹲][绝][加一][单曲循环][红心][橙心][黄心][绿心][蓝心][紫心][闪烁][西西疑问][多多无语][多多耍酷][西西发怒][多多笑哭][多多亲吻][多多大笑][西西再见][西西奸笑][西西惊讶][多多比耶][多多可怜][西西流汗][西西呕吐][多多难过][多多捂脸][西西晕了][西西机智][西西心动][西西惊吓][多多大哭][多多瞌睡][云比心][云沙发][云抱抱][云撒糖][云口罩][火钳刘明][好听哭了][星星眼][嗨起来][狗头][菜狗][头秃][柠檬][夺笋][打Call][彩虹屁][摸鱼][小红花][VIP][逢考必过][100分][666][太难了][Respect][SKR][YYDS]";
  assert.ok(!mapCommentEmoji(labels).includes("["));
  assert.equal(
    mapCommentEmoji(
      "[微笑][飞吻][狗头][多多亲吻][西西呕吐][头秃][打Call][VIP][666][YYDS]",
    ),
    "🙂😘🐶😘🤮🧑‍🦲📣👑🤙🏆",
  );
  assert.equal(
    mapCommentEmoji("[赞][认可][强][多多亲吻][亲吻][云抱抱][抱抱]"),
    "👍👍👍😘😘🫂🫂",
  );
});

test("maps new labels in nested replies without changing unknown labels or source comments", () => {
  const comments = [
    {
      content: "前缀[云沙发][菜狗][未知表情]后缀",
      commentId: 8,
      user: { nickname: "[微笑]" },
      beReplied: [
        { content: "[西西心动]", beReplied: [{ content: "[YYDS][文字通知]" }] },
      ],
    },
  ];
  const original = structuredClone(comments);
  assert.deepEqual(mapCommentListEmoji(comments), [
    {
      ...comments[0],
      content: "前缀🛋️🥬🐶[未知表情]后缀",
      beReplied: [{ content: "💓", beReplied: [{ content: "🏆[文字通知]" }] }],
    },
  ]);
  assert.deepEqual(comments, original);
});
