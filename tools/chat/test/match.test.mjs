import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { detect } from "../src/match.js";
import { SCRIPTS } from "../src/replies.js";
import { NO, YES } from "./sentences.mjs";

describe("当场回怎么认", () => {
  for (const [kind, list] of Object.entries(YES)) {
    test(`${kind}：${list.length} 句都只认出这一种`, () => {
      assert.ok(list.length >= 12);
      assert.deepEqual(list.filter((s) => detect(s).join() !== kind).map((s) => `${s} → ${detect(s)}`), []);
    });
  }
  test(`${NO.length} 句不该认出来的`, () => {
    assert.ok(NO.length >= 40);
    assert.deepEqual(NO.filter((s) => detect(s).length).map((s) => `${s} → ${detect(s)}`), []);
  });
  test("认出两种以上", () => {
    for (const s of ["能教我吗，多少钱", "这个怎么做的？能帮我做一条吗", "我们公司想用AI，做一条视频多少钱"]) assert.ok(detect(s).length >= 2, s);
  });
  test("四份稿子一字不改", () => {
    assert.deepEqual(SCRIPTS, {
      howto: "做法会陆续放到 bandu.studio，免费下载，也可以直接交给你的 Agent 用。先从地铁那条开始放。你想做哪种片？我告诉你先看哪一部分。",
      order: "可以聊。先告诉我三件事：给谁看，大概多长，什么时候要。有喜欢的参考片也发我一条。我看完告诉你能不能做、大概多少钱。",
      company: "先不谈工具。你们现在哪件事最费人，一周要做几次，做错了会怎样？说清这三样，我就能告诉你值不值得做。想细聊可以约一小时。",
      kids: "你是自己带孩子，还是在做这方面的课或者机构？孩子多大？我这边有春卷这个角色和现成的片子，看看能一起做点什么。",
    });
  });
});
