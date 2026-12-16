// ===== 목표 규칙 (한 곳) =====
//
// 목표 목록 = [커트라인(있으면), 희망 점수(있고 커트라인보다 높으면)]
// 지금 목표 = 그중 아직 못 넘긴 첫 번째
//
// 이 파일이 원본이다. 개별분석(n8n 코드 노드)에는 targetGoal 함수를 글자 그대로 붙여 쓰고, 테스트룸에는 이 파일을 통째로 복사해 둔다(js/target-goal.js).
// 규칙이 바뀌면 여기를 고치고, tests/target-goal.test.js 를 돌린 뒤, 붙여 쓴 곳도 같이 바꾼다.
//
// 브라우저 전역 함수 방식(다른 js 파일과 동일). 전역 이름은 targetGoal 하나만 만든다.
// 입력은 신청서 DB 한 줄, 또는 신청서 화면에서 모은 값(칸 이름이 DB와 같다).

/**
 * @param {Object} app - 신청서 한 건
 *   has_toefl_score, score_total_new, score_total_old, score_{reading|listening|writing|speaking}_new,
 *   no_target_score, target_cutoff_new, target_{reading|listening|writing|speaking}_new,
 *   target_wish_new, target_wish_{reading|listening|writing|speaking},
 *   target_cutoff_old, target_{reading|listening|writing|speaking}_old (호주 탭)
 * @param {Object} [latest] - 수강 중 최신 성적(레벨). { overall, reading, listening, writing, speaking }
 *   주면 신청서의 현재 점수 대신 이 성적으로 "넘김"을 판정한다. 안 주면 신청 시점 기준이다.
 * @returns {Object}
 *   scale        'new'(1~6 레벨) | 'old'(호주 0~120)
 *   current      { scale: 'new'|'old'|null, raw, level, sections }
 *   cutoff       { total, sections } | null     커트라인 (없으면 null)
 *   wish         { total, sections } | null     희망 점수 (없으면 null)
 *   wishIgnored  희망 점수가 커트라인보다 높지 않아 목표로 치지 않음
 *   goals        [{ no: 1|2, kind: 'cutoff'|'wish', total, sections, met, why, remain, unknown }]
 *                why: 'met' | 'no_score' | 'below' | 'same_band' | 'section_below' | 'section_unknown'
 *                remain: 총점은 넘겼고 아직 못 넘긴 영역 이름들, unknown: 비교할 수 없는 영역 이름들
 *   now          goals 중 아직 못 넘긴 첫 번째 | null
 */
function targetGoal(app, latest) {
    app = app || {};
    var SECTIONS = ['reading', 'listening', 'writing', 'speaking'];

    function num(v) {
        if (v == null || String(v).trim() === '') return null;
        var n = Number(v);
        return isFinite(n) ? n : null;
    }
    // 레벨 값(1~6, 0.5 단위)만 인정
    function level(v) {
        var n = num(v);
        return (n !== null && n >= 1 && n <= 6 && Math.round(n * 2) === n * 2) ? n : null;
    }
    // 옛 총점(0~120) → 레벨 구간. 신청서 드롭다운, 개별분석 환산표와 같은 구간.
    function oldToLevel(t) {
        return t >= 111 ? 6 : t >= 101 ? 5.5 : t >= 91 ? 5 : t >= 81 ? 4.5 :
               t >= 66 ? 4 : t >= 52 ? 3.5 : t >= 39 ? 3 : t >= 29 ? 2.5 : 2;
    }
    function readSections(keyOf, read) {
        var out = {};
        for (var i = 0; i < SECTIONS.length; i++) {
            var v = read(app[keyOf(SECTIONS[i])]);
            if (v !== null) out[SECTIONS[i]] = v;
        }
        return out;
    }
    function hasAny(obj) { for (var k in obj) { if (obj.hasOwnProperty(k)) return true; } return false; }

    // ----- 현재 점수 -----
    var current = { scale: null, raw: null, level: null, sections: {} };
    if (latest) {
        var lv = level(latest.overall);
        if (lv !== null) {
            current = { scale: 'new', raw: lv, level: lv, sections: {} };
            for (var i = 0; i < SECTIONS.length; i++) {
                var sv = level(latest[SECTIONS[i]]);
                if (sv !== null) current.sections[SECTIONS[i]] = sv;
            }
        }
    } else if (String(app.has_toefl_score || '').toLowerCase() === 'yes') {
        var rawNew = num(app.score_total_new), rawOld = num(app.score_total_old);
        var raw = rawNew !== null ? rawNew : rawOld;
        if (raw !== null && raw <= 6 && level(raw) !== null) {
            current = { scale: 'new', raw: raw, level: raw,
                        sections: readSections(function (s) { return 'score_' + s + '_new'; }, level) };
        } else if (raw !== null && raw > 6 && raw <= 120) {
            current = { scale: 'old', raw: raw, level: oldToLevel(raw), sections: {} };
        }
    }

    // ----- 커트라인 -----
    var noCutoffFlag = app.no_target_score === true || app.no_target_score === 'true';
    var cutNew = level(app.target_cutoff_new);
    var cutNewSec = readSections(function (s) { return 'target_' + s + '_new'; }, level);
    var cutOld = num(app.target_cutoff_old);
    if (cutOld !== null && !(cutOld >= 7 && cutOld <= 120)) cutOld = null;
    var cutOldSec = readSections(function (s) { return 'target_' + s + '_old'; }, num);

    // 호주(0~120) 목표는 레벨 목표가 하나도 없을 때만 인정한다.
    var scale = (cutNew === null && !hasAny(cutNewSec) && (cutOld !== null || hasAny(cutOldSec))) ? 'old' : 'new';

    var cutoff = null;
    if (!noCutoffFlag) {
        if (scale === 'new' && (cutNew !== null || hasAny(cutNewSec))) cutoff = { total: cutNew, sections: cutNewSec };
        if (scale === 'old') cutoff = { total: cutOld, sections: cutOldSec };
    }

    // ----- 희망 점수 (레벨 체계만) -----
    var wish = null, wishIgnored = false;
    var wishTotal = level(app.target_wish_new);
    if (scale === 'new' && wishTotal !== null) {
        wish = { total: wishTotal, sections: readSections(function (s) { return 'target_wish_' + s; }, level) };
        if (cutoff && cutoff.total !== null && wishTotal <= cutoff.total) wishIgnored = true;
    }

    // ----- "넘김" 판정 -----
    function judge(goal) {
        var out = { why: 'met', remain: [], unknown: [] };
        if (current.scale === null) { out.why = 'no_score'; return out; }
        var secKeys = [];
        for (var i = 0; i < SECTIONS.length; i++) { if (goal.sections[SECTIONS[i]] != null) secKeys.push(SECTIONS[i]); }

        if (scale === 'old') {
            // 호주: 같은 0~120 체계끼리만 비교한다.
            if (current.scale === 'old' && goal.total !== null && current.raw < goal.total) { out.why = 'below'; return out; }
            if (current.scale !== 'old' || secKeys.length) { out.why = 'section_unknown'; out.unknown = secKeys; }
            return out;
        }
        if (current.scale === 'old') {
            // 옛 0~120 점수: 구간이 목표보다 확실히 높을 때만 넘김. 같은 구간이면 못 넘긴 것으로 본다.
            if (goal.total !== null) {
                if (current.level < goal.total) { out.why = 'below'; return out; }
                if (current.level === goal.total) { out.why = 'same_band'; return out; }
            }
            // 옛 영역 점수(0~30)는 레벨 목표와 비교하지 않는다.
            if (secKeys.length) { out.why = 'section_unknown'; out.unknown = secKeys; }
            return out;
        }
        if (goal.total !== null && current.level < goal.total) { out.why = 'below'; return out; }
        for (var j = 0; j < secKeys.length; j++) {
            var cur = current.sections[secKeys[j]];
            if (cur == null) out.unknown.push(secKeys[j]);
            else if (cur < goal.sections[secKeys[j]]) out.remain.push(secKeys[j]);
        }
        if (out.remain.length) out.why = 'section_below';
        else if (out.unknown.length) out.why = 'section_unknown';
        return out;
    }

    // ----- 목표 목록, 지금 목표 -----
    var goals = [];
    function push(kind, goal) {
        var j = judge(goal);
        goals.push({ no: goals.length + 1, kind: kind, total: goal.total, sections: goal.sections,
                     met: j.why === 'met', why: j.why, remain: j.remain, unknown: j.unknown });
    }
    if (cutoff) push('cutoff', cutoff);
    if (wish && !wishIgnored) push('wish', wish);

    var now = null;
    for (var g = 0; g < goals.length; g++) { if (!goals[g].met) { now = goals[g]; break; } }

    return { scale: scale, current: current, cutoff: cutoff, wish: wish, wishIgnored: wishIgnored,
             goals: goals, now: now };
}

/**
 * 화면에 쓸 글자. 공홈의 관리자·학생 화면이 같은 글자를 쓰도록 한 곳에 둔다.
 * @param {Object} g - targetGoal() 결과
 * @returns {{cutoff: string, wish: string, now: string, note: string, line: string, fmt: Function}}
 *   cutoff '4.5' | '없음',  wish '5.5' | '-',  now 지금 목표 '5.5' | '없음',  note 그 까닭,  line = now (note)
 */
targetGoal.describe = function (g) {
    var NAMES = { reading: 'Reading', listening: 'Listening', writing: 'Writing', speaking: 'Speaking' };
    function fmt(v) { return v == null ? '-' : (g.scale === 'old' ? v + '점' : Number(v).toFixed(1)); }
    function secList(goal, keys) {
        var out = [];
        for (var i = 0; i < keys.length; i++) out.push(NAMES[keys[i]] + ' ' + fmt(goal.sections[keys[i]]));
        return out.join(', ');
    }
    var cutGoal = (g.goals.length && g.goals[0].kind === 'cutoff') ? g.goals[0] : null;
    var passedCut = (cutGoal && cutGoal.met) ? '커트라인 ' + fmt(cutGoal.total) + ' 이미 넘김' : '';
    var now = '없음', note;

    if (g.now && g.now.kind === 'wish') {
        now = fmt(g.now.total);
        note = '희망 점수 · ' + (cutGoal ? passedCut : '커트라인 없음');
    } else if (g.now) {
        now = fmt(g.now.total);
        if (g.now.why === 'section_below') note = '커트라인 · Overall은 넘김, 남은 영역 ' + secList(g.now, g.now.remain);
        else if (g.now.why === 'section_unknown') note = '커트라인 · 영역별 점수 확인 필요';
        else note = '커트라인';
    } else if (g.goals.length) {
        // 목표를 다 넘김
        var parts = [];
        if (cutGoal) parts.push(passedCut);
        parts.push((g.wish && !g.wishIgnored) ? '희망 점수 ' + fmt(g.wish.total) + '도 넘김' : '희망 점수 미기재');
        note = parts.join(', ');
    } else {
        note = '커트라인 없음, 희망 점수 미기재';
    }
    return { cutoff: g.cutoff ? fmt(g.cutoff.total) : '없음', wish: g.wish ? fmt(g.wish.total) : '-',
             now: now, note: note, line: now + ' (' + note + ')', fmt: fmt };
};

/**
 * 수강 중 흐름 (마이페이지, 관리자 성적 그래프가 같이 쓴다).
 * 신청서 한 줄 + 수강 중 성적들 + 학생이 고른 답으로 "지금 어느 단계인가"를 정한다.
 * 목표 하나는 "한 번의 시험"이 그 목표의 모든 조건(총점+영역)을 넘기면 달성이다. 그 뒤 점수가 내려가도
 * 달성한 성적표는 남아 있으므로 달성은 그대로다. (여러 시험의 영역을 섞어 맞추는 방식은 쓰지 않는다)
 * @param {Object} app - 신청서 한 건
 * @param {Array|Object|null} tests - 수강 중 성적(레벨)을 날짜순으로. 한 줄은 { overall, reading, listening, writing, speaking }.
 *   한 줄만 주면 그 성적 하나로 본다. 없으면 null
 * @param {string|null} choice - 목표를 넘긴 뒤 학생이 고른 답: null(아직 안 고름) | 'continue'(더 할래요) | 'finish'(마무리)
 * @returns {Object}
 *   step     'none'          목표가 없다
 *            'chasing'       첫 목표를 향해 가는 중
 *            'chasing_next'  첫 목표는 넘겼고 다음 목표를 향해 가는 중
 *            'celebrate'     수강 중에 목표를 넘겼다 → 축하 + "마무리 / 더 할래요"
 *            'finish'        학생이 마무리를 골랐다
 *            'suggest'       신청 때 이미 넘긴 목표뿐이고 다음 목표가 없다 → 축하 없이 목표 정하기 권유
 *   apply    신청 시점 판정 (targetGoal(app))
 *   cur      지금 판정. 목표별 met 은 "어느 한 시험이라도 넘겼는가", 못 넘긴 목표의 남은 거리는 최신 성적 기준.
 *            달성한 목표에는 hitBy = 그 목표를 넘긴 마지막 시험의 번호(tests 안 위치)
 *   reached  지금까지 넘긴 마지막 목표 | null
 *   earned   reached 를 수강 중에 넘겼는가 (신청 때 이미 넘긴 목표는 false → 축하하지 않는다)
 */
targetGoal.progress = function (app, tests, choice) {
    if (tests && !Array.isArray(tests)) tests = [tests];
    tests = tests || [];
    var apply = targetGoal(app);
    var cur = tests.length ? targetGoal(app, tests[tests.length - 1]) : apply;
    // 목표별로 한 번의 시험이 모든 조건을 넘겼는지 본다 (목표 목록은 신청서로만 정해져 시험마다 같다)
    for (var t = 0; t < tests.length; t++) {
        var byTest = targetGoal(app, tests[t]).goals;
        for (var gi = 0; gi < cur.goals.length; gi++) {
            if (byTest[gi] && byTest[gi].met) {
                cur.goals[gi].met = true; cur.goals[gi].why = 'met';
                cur.goals[gi].remain = []; cur.goals[gi].unknown = [];
                cur.goals[gi].hitBy = t;
            }
        }
    }
    cur.now = null;
    for (var ni = 0; ni < cur.goals.length; ni++) { if (!cur.goals[ni].met) { cur.now = cur.goals[ni]; break; } }
    var reached = null;
    for (var i = 0; i < cur.goals.length; i++) { if (cur.goals[i].met) reached = cur.goals[i]; else break; }
    var earned = false;
    if (reached) {
        earned = true;
        for (var j = 0; j < apply.goals.length; j++) {
            if (apply.goals[j].kind === reached.kind && apply.goals[j].met) earned = false;
        }
    }
    var step;
    if (!cur.goals.length) step = 'none';
    else if (choice === 'finish') step = 'finish';
    else if (!reached) step = 'chasing';
    else if (!earned) step = cur.now ? 'chasing_next' : 'suggest';
    else if (cur.now && choice === 'continue') step = 'chasing_next';
    else step = 'celebrate';
    return { step: step, apply: apply, cur: cur, reached: reached, earned: earned };
};