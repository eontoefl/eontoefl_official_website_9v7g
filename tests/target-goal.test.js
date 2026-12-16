"use strict";

// js/target-goal.js 검증 — 목표 목록, "넘김" 판정, 지금 목표.
// 브라우저 전역 함수 파일이라 vm 컨텍스트에 통째로 실행해 전역 함수를 꺼내 쓴다.
// 실행: node tests/target-goal.test.js          (표까지 보려면 뒤에 --table)

const assert = require("assert").strict;
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "js", "target-goal.js"), "utf8");
const ctx = vm.createContext({});
vm.runInContext(src, ctx, { filename: "target-goal.js" });
const targetGoal = ctx.targetGoal;

// 짧게 쓰기 위한 도우미
const S = (r, l, w, s) => ({ reading: r, listening: l, writing: w, speaking: s });
function app(o) {
    const a = {};
    if (o.cur != null) { a.has_toefl_score = "yes"; if (o.cur <= 6) a.score_total_new = o.cur; else a.score_total_old = o.cur; }
    else a.has_toefl_score = "no";
    if (o.curSec) for (const k in o.curSec) a["score_" + k + "_new"] = o.curSec[k];
    if (o.cut != null) a.target_cutoff_new = o.cut;
    if (o.cutSec) for (const k in o.cutSec) if (o.cutSec[k] != null) a["target_" + k + "_new"] = o.cutSec[k];
    if (o.wish != null) a.target_wish_new = o.wish;
    if (o.noCut) a.no_target_score = true;
    if (o.cutOld != null) a.target_cutoff_old = o.cutOld;
    return a;
}

// [번호, 설명, 입력, 최신 성적(수강 중), 기대: 지금 목표 번호(0=없음), 지금 목표 점수, 목표1 판정]
const CASES = [
    [1,  "점수 없음 / 커트 4.5 / 희망 없음",                  { cut: 4.5 },                         null, 1, 4.5, "no_score"],
    [2,  "현재 3.5 / 커트 4.5 / 희망 5.0",                    { cur: 3.5, cut: 4.5, wish: 5 },      null, 1, 4.5, "below"],
    [3,  "현재 3.5 / 커트 4.5 / 희망 없음",                   { cur: 3.5, cut: 4.5 },               null, 1, 4.5, "below"],
    [4,  "현재 5.0 / 커트 4.5 / 희망 5.5",                    { cur: 5, cut: 4.5, wish: 5.5 },      null, 2, 5.5, "met"],
    [5,  "현재 5.0 / 커트 4.5 / 희망 없음",                   { cur: 5, cut: 4.5 },                 null, 0, null, "met"],
    [6,  "현재 5.0 / 커트 4.5 / 희망 5.0 (현재와 같음)",      { cur: 5, cut: 4.5, wish: 5 },        null, 0, null, "met"],
    [7,  "현재 6.0 / 커트 5.5 / 희망 6.0",                    { cur: 6, cut: 5.5, wish: 6 },        null, 0, null, "met"],
    [8,  "현재 4.5(스피킹 3.5) / 커트 4.0 + 스피킹 4.0 / 희망 5.0",
         { cur: 4.5, curSec: S(5, 5, 4.5, 3.5), cut: 4, cutSec: S(null, null, null, 4), wish: 5 }, null, 1, 4, "section_below"],
    [9,  "현재 4.5(스피킹 4.0) / 커트 4.0 + 스피킹 4.0 / 희망 5.0",
         { cur: 4.5, curSec: S(5, 5, 4.5, 4), cut: 4, cutSec: S(null, null, null, 4), wish: 5 },   null, 2, 5, "met"],
    [10, "옛 74점(4.0 구간) / 커트 4.0 / 희망 없음",          { cur: 74, cut: 4 },                  null, 1, 4, "same_band"],
    [11, "옛 86점(4.5 구간) / 커트 4.0 / 희망 5.0",           { cur: 86, cut: 4, wish: 5 },         null, 2, 5, "met"],
    [12, "옛 86점(4.5 구간) / 커트 4.0 / 희망 없음",          { cur: 86, cut: 4 },                  null, 0, null, "met"],
    [13, "옛 108점(5.5 구간) / 커트 4.0 + 영역별 4.0",        { cur: 108, cut: 4, cutSec: S(4, 4, 4, 4) }, null, 1, 4, "section_unknown"],
    [14, "점수 없음 / 커트라인 없음 / 희망 5.0",              { noCut: true, wish: 5 },             null, 1, 5, "no_score"],
    [15, "점수 없음 / 커트라인 없음 / 희망 없음",             { noCut: true },                      null, 0, null, null],
    [16, "현재 4.0 / 커트라인 없음 / 희망 5.0",               { cur: 4, noCut: true, wish: 5 },     null, 1, 5, "below"],
    [17, "현재 5.0 / 커트라인 없음 / 희망 5.0",               { cur: 5, noCut: true, wish: 5 },     null, 0, null, "met"],
    [18, "현재 3.5 / 커트 4.5 / 희망 4.0 (커트보다 낮음)",    { cur: 3.5, cut: 4.5, wish: 4 },      null, 1, 4.5, "below"],
    [19, "옛 '목표 없음' 건: 표시는 켜져 있고 커트 4.5 값이 남아 있음", { cur: 3.5, cut: 4.5, noCut: true }, null, 0, null, null],
    [20, "수강 중: 신청 3.5 / 커트 4.5 / 희망 5.0 → 최신 4.5", { cur: 3.5, cut: 4.5, wish: 5 },     { overall: 4.5 }, 2, 5, "met"],
    [21, "수강 중: 신청 3.5 / 커트 4.5 / 희망 5.0 → 최신 5.0", { cur: 3.5, cut: 4.5, wish: 5 },     { overall: 5 },   0, null, "met"],
    [22, "수강 중: 신청 5.0 / 커트 4.5 / 희망 5.5 → 최신 5.0", { cur: 5, cut: 4.5, wish: 5.5 },     { overall: 5 },   2, 5.5, "met"],
    [23, "호주(0~120): 현재 70점 / 커트 79점",                { cur: 70, cutOld: 79 },              null, 1, 79, "below"],
];

let passed = 0;
const rows = [];
for (const [no, name, input, latest, expNo, expTotal, expWhy1] of CASES) {
    const r = targetGoal(app(input), latest || undefined);
    try {
        assert.equal(r.now ? r.now.no : 0, expNo, "지금 목표 번호");
        assert.equal(r.now ? r.now.total : null, expTotal, "지금 목표 점수");
        assert.equal(r.goals.length ? r.goals[0].why : null, expWhy1, "목표1 판정");
        passed++;
    } catch (error) {
        process.stderr.write("FAIL " + no + " " + name + "\n" + error.message + "\n");
        process.exitCode = 1;
    }
    rows.push({ no, name, goals: r.goals.map(g => g.total + (g.met ? "(넘김)" : "")).join(" → ") || "없음",
                now: r.now ? "목표" + r.now.no + " " + r.now.total : "없음" });
}

// 그 밖의 확인
(function extra() {
    const a = targetGoal(app({ cur: 3.5, cut: 4.5, wish: 4 }));
    assert.equal(a.wishIgnored, true);            // 커트보다 낮은 희망은 목표로 치지 않는다
    assert.equal(a.goals.length, 1);
    const b = targetGoal(app({ cur: 5, cut: 4.5, wish: 5.5 }));
    assert.equal(b.goals[0].met, true);           // 신청 때 이미 넘긴 목표1 (5단계: 축하하지 않음)
    const c = targetGoal({});                     // 빈 입력에도 죽지 않는다
    assert.equal(c.now, null); assert.equal(c.goals.length, 0);
    const d = targetGoal(app({ cur: 23, cut: 2.5 }));
    assert.equal(d.current.level, 2);             // 28점 이하는 2.0 구간
    passed += 4;
})();

// 화면 글자 (관리자 창·목록·TXT·엑셀이 같이 쓰는 한 줄)
const TEXTS = [
    ["커트라인 못 넘김",            { cur: 3.5, cut: 4.5 },                 "4.5 (커트라인)"],
    ["커트라인 넘김 + 희망",        { cur: 5, cut: 4.5, wish: 5.5 },        "5.5 (희망 점수 · 커트라인 4.5 이미 넘김)"],
    ["커트라인 없음 + 희망",        { noCut: true, wish: 5 },               "5.0 (희망 점수 · 커트라인 없음)"],
    ["커트라인 넘김, 희망 없음",    { cur: 5, cut: 4.5 },                   "없음 (커트라인 4.5 이미 넘김, 희망 점수 미기재)"],
    ["커트라인 없음, 희망 없음",    { noCut: true },                        "없음 (커트라인 없음, 희망 점수 미기재)"],
    ["Overall 넘김, 영역 남음",     { cur: 4, curSec: S(4, 4.5, 3.5, 4), cut: 4, cutSec: S(4, 4.5, 4, 4.5) },
                                                                            "4.0 (커트라인 · Overall은 넘김, 남은 영역 Writing 4.0, Speaking 4.5)"],
    ["영역 점수를 모름",            { cur: 4, cut: 4, cutSec: S(null, null, 4, null) }, "4.0 (커트라인 · 영역별 점수 확인 필요)"],
    ["옛 0~120점 커트라인",         { cur: 46, cutOld: 100 },               "100점 (커트라인)"],
];
for (const [name, input, expectLine] of TEXTS) {
    try { assert.equal(targetGoal.describe(targetGoal(app(input))).line, expectLine); passed++; }
    catch (e) { process.stdout.write("실패 [글자] " + name + ": " + e.message.split("\n")[0] + "\n"); process.exitCode = 1; }
}
(function textParts() {
    const t = targetGoal.describe(targetGoal(app({ noCut: true })));
    assert.equal(t.cutoff, "없음"); assert.equal(t.wish, "-"); assert.equal(t.now, "없음");
    const u = targetGoal.describe(targetGoal(app({ cur: 3.5, cut: 4.5, wish: 5 })));
    assert.equal(u.cutoff, "4.5"); assert.equal(u.wish, "5.0"); assert.equal(u.now, "4.5");
    passed += 2;
})();
// 수강 중 흐름 (마이페이지, 관리자 성적 그래프)
const L = (o, r, l, w, s) => ({ overall: o, reading: r, listening: l, writing: w, speaking: s });
const FLOW = [
    ["목표 없음",                                   { noCut: true },                       L(4),   null,       "none"],
    ["커트 4.5, 시험 4.0",                          { cur: 3.5, cut: 4.5 },                L(4),   null,       "chasing"],
    ["커트 4.5, 시험 4.5 → 축하",                   { cur: 3.5, cut: 4.5 },                L(4.5), null,       "celebrate"],
    ["커트 4.5·희망 5.5, 시험 4.5 → 희망이 있어도 축하부터", { cur: 3.5, cut: 4.5, wish: 5.5 }, L(4.5), null,  "celebrate"],
    ["위에서 더 할래요",                            { cur: 3.5, cut: 4.5, wish: 5.5 },     L(4.5), "continue", "chasing_next"],
    ["위에서 마무리",                               { cur: 3.5, cut: 4.5, wish: 5.5 },     L(4.5), "finish",   "finish"],
    ["더 할래요 뒤 희망 5.5까지 달성 → 다시 축하",  { cur: 3.5, cut: 4.5, wish: 5.5 },     L(5.5), "continue", "celebrate"],
    ["결정 10: 커트 4.5·현재 5.0·희망 5.5, 시험 5.0 → 축하 없음", { cur: 5, cut: 4.5, wish: 5.5 }, L(5), null, "chasing_next"],
    ["결정 10 뒤 시험 5.5 → 축하",                  { cur: 5, cut: 4.5, wish: 5.5 },       L(5.5), null,       "celebrate"],
    ["신청 때 커트라인을 넘겼고 희망 없음(옛 신청)", { cur: 5, cut: 4.5 },                 L(5),   null,       "suggest"],
    ["커트라인 없음·희망 5.0, 시험 4.5",            { noCut: true, wish: 5 },              L(4.5), null,       "chasing"],
    ["커트라인 없음·희망 5.0, 시험 5.0 → 축하",     { noCut: true, wish: 5 },              L(5),   null,       "celebrate"],
    ["총점은 넘겼지만 영역이 남음",                 { cur: 3.5, cut: 4, cutSec: S(null, null, 4, null) }, L(4, 4, 4, 3.5, 4), null, "chasing"],
    ["영역까지 넘김 → 축하",                        { cur: 3.5, cut: 4, cutSec: S(null, null, 4, null) }, L(4, 4, 4, 4, 4),   null, "celebrate"],
    ["옛 95점(같은 구간)·커트 5.0, 시험 5.0 → 축하", { cur: 95, cut: 5 },                  L(5),   null,       "celebrate"],
    ["성적이 아직 없음",                            { cur: 3.5, cut: 4.5 },                null,   null,       "chasing"],
    // 한 번이라도 넘긴 시험이 있으면 달성 (그 뒤 점수가 내려가도)
    ["커트 4.0: 3.5→4.0→3.5 → 그래도 달성(축하)",     { cur: 3, cut: 4 },   [L(3.5), L(4), L(3.5)], null, "celebrate"],
    ["같은 경우 더 할래요·희망 4.5 → 다음 목표 중",  { cur: 3, cut: 4, wish: 4.5 }, [L(3.5), L(4), L(3.5)], "continue", "chasing_next"],
    ["영역을 여러 시험에서 나눠 넘김 → 아직 못 넘김",  { cur: 3.5, cut: 4, cutSec: S(4, null, 4, null) }, [L(4, 4, 4, 3.5, 4), L(4, 3.5, 4, 4, 4)], null, "chasing"],
    ["마무리 뒤 점수가 내려감 → 그대로 마무리",      { cur: 3, cut: 4 },   [L(4), L(3.5)], "finish", "finish"],
];
for (const [name, input, latest, choice, expectStep] of FLOW) {
    try { assert.equal(targetGoal.progress(app(input), latest, choice).step, expectStep); passed++; }
    catch (e) { process.stdout.write("실패 [흐름] " + name + ": " + e.message.split("\n")[0] + "\n"); process.exitCode = 1; }
}
// 달성한 시험 번호(hitBy)와 남은 거리(최신 성적 기준)
{
    const p = targetGoal.progress(app({ cur: 3, cut: 4, wish: 5 }), [L(3.5), L(4), L(4.5), L(3.5)], "continue");
    try { assert.equal(p.reached.hitBy, 2); assert.equal(p.cur.now.kind, "wish"); assert.equal(p.cur.current.level, 3.5); passed++; }
    catch (e) { process.stdout.write("실패 [달성 시험 번호]: " + e.message.split("\n")[0] + "\n"); process.exitCode = 1; }
}
if (process.argv.includes("--table")) for (const r of rows) process.stdout.write([r.no, r.name, r.goals, r.now].join(" | ") + "\n");
process.stdout.write((process.exitCode ? "실패 있음. " : "모두 통과. ") + passed + " / " + (CASES.length + 4 + TEXTS.length + 2 + FLOW.length + 1) + "\n");
