// Application Form JavaScript

// n8n AI 자동분석 웹훅 URL
const N8N_WEBHOOK_URL = 'https://eontoefl.app.n8n.cloud/webhook/eontoefl-application-webhook';

// 편집 모드 전역 변수
let isEditMode = false;
let editApplicationId = null;

const APPLICATION_LOGIN_REDIRECT = 'login.html?redirect=' + encodeURIComponent('application-form.html');
const APPLICATION_DRAFT_SESSION_KEY = 'iontoefl_application_draft_session';
const APPLICATION_DRAFT_HANDOFF_KEY = 'iontoefl_application_draft_handoff';
const APPLICATION_SIGNUP_FIELDS = new Set(['account_nickname', 'account_password', 'account_password_confirm', 'agree_terms', 'agree_marketing']);
const APPLICATION_DRAFT_EXCLUDED_FIELDS = new Set(['account_password', 'account_password_confirm', 'agree_terms', 'privacy_agreement', 'agree_marketing']);
const applicationState = {
    user: null,
    isAnonymous: true,
    draftKey: null,
    draftApplicationId: null,
    checkedNickname: '',
    nicknameAvailable: false,
    checkedEmail: '',
    emailAvailable: false,
    restartForm: false   // 재시작(수강 2) 신청서 화면: 숨김·필수 완화가 적용된 상태
};
let nicknameCheckTimer = null;
let emailCheckTimer = null;
let emailVerify = null;   // 이메일 인증 부품 (비로그인 신규 전용, setupAccountFields에서 1회 붙임)
let nicknameComposing = false;
let applicationAutoSaveTimeout = null;
let applicationCompleted = false;

// ===== 목표 점수(6번) · 마감 기한(7번) =====
// "지금 목표" 판정은 js/target-goal.js 의 targetGoal() 하나가 한다.
// 여기서는 화면 상태를 맞추고, 같은 판정으로 안내 문장과 제출 검사를 만든다.
const TG_SECTIONS = ['reading', 'listening', 'writing', 'speaking'];

function tgEls() {
    const q = (s) => document.querySelector(s);
    return {
        cut: q('select[name="target_cutoff_new"]'),
        wish: q('select[name="target_wish_new"]'),
        noCut: document.getElementById('noTargetScore'),
        same: document.getElementById('targetWishSame'),
        secOn: document.getElementById('targetSecOn'),
        secPanel: document.getElementById('targetSecPanel'),
        read: document.getElementById('targetRead'),
        secs: TG_SECTIONS.map(s => q(`select[name="target_${s}_new"]`))
    };
}

/** 화면에 적힌 값을 신청서 한 줄 모양으로 만든다 (targetGoal 입력). 잠긴 칸은 빈 값으로 본다. */
function readTargetInput() {
    const el = tgEls();
    const val = (name) => { const i = document.querySelector(`[name="${name}"]`); return i ? i.value : ''; };
    const hasScore = document.querySelector('input[name="has_toefl_score"]:checked');
    const app = { has_toefl_score: hasScore ? hasScore.value : 'no' };
    // 현재 점수는 두 탭을 모두 읽는다. 저장도 두 탭 값이 모두 들어가고, 판정은 개정후 값이 있으면 그것을 쓴다.
    // (열려 있는 탭만 읽으면 화면 안내와 저장된 뒤의 판정이 달라진다)
    app.score_total_new = val('score_total_new');
    app.score_total_old = val('score_total_old');
    TG_SECTIONS.forEach(s => { app[`score_${s}_new`] = val(`score_${s}_new`); });
    const noCut = !!(el.noCut && el.noCut.checked);
    const same = !noCut && !!(el.same && el.same.checked);
    const secOn = !noCut && !!(el.secOn && el.secOn.checked);
    app.no_target_score = noCut;
    app.target_cutoff_new = (noCut || !el.cut) ? '' : el.cut.value;
    TG_SECTIONS.forEach((s, i) => { app[`target_${s}_new`] = (secOn && el.secs[i]) ? el.secs[i].value : ''; });
    app.target_wish_new = (same || !el.wish) ? '' : el.wish.value;
    return { app, noCut, same, secOn };
}

/**
 * 6번의 지금 상태.
 * @returns {{kind: 'none'|'ok'|'passed'|'warn', html?: string, block: boolean, alert?: string, focus?: Element}}
 *   kind·html 은 화면의 안내 문장, block·alert 는 제출 검사.
 */
function getTargetStatus() {
    const oldTab = document.getElementById('oldTargetSection');
    if (oldTab && oldTab.classList.contains('active')) {
        // 호주 토플 탭은 그대로: 커트라인(Total)만 필수
        const oldCut = document.querySelector('[name="target_cutoff_old"]');
        if (oldCut && oldCut.value.trim() === '') {
            return { kind: 'none', block: true, alert: '지원 기관이 요구하는 최소 점수(Total)를 입력해주세요.', focus: oldCut };
        }
        return { kind: 'none', block: false };
    }
    const el = tgEls();
    if (!el.cut || !el.wish || typeof targetGoal !== 'function') return { kind: 'none', block: false };

    const { app, noCut, same } = readTargetInput();
    const g = targetGoal(app);
    const fx = (v) => Number(v).toFixed(1);
    const jo = (v, a, b) => (Math.round(Number(v) * 10) % 10 === 0 ? a : b);   // 4.0(영)은 받침 있음, 4.5(오)는 없음
    const C = (v) => `<b class="tg-c">${fx(v)}</b>`;
    const W = (v) => `<b class="tg-w">${fx(v)}</b>`;
    const cut = g.cutoff ? g.cutoff.total : null;
    const wish = g.wish ? g.wish.total : null;
    // 현재 점수가 이미 6.0이면 더 높은 점수가 없다. 받고 싶은 점수를 요구하지 않는다.
    const maxed = g.current.level !== null && g.current.level >= 6;
    const maxedHtml = '현재 점수가 이미 최고 점수(6.0)예요. 그대로 제출하시면 됩니다.';
    const tooLow = () => ({
        kind: 'warn', html: `현재 점수가 이미 ${W(wish)} 이상이에요. 더 높은 점수를 골라주세요.`,
        block: true, alert: `현재 점수가 이미 ${fx(wish)} 이상이에요. 내가 받고 싶은 점수를 더 높게 골라주세요.`, focus: el.wish
    });

    // 커트라인 없음: 받고 싶은 점수가 목표
    if (noCut) {
        if (wish === null && maxed) return { kind: 'passed', html: maxedHtml, block: false };
        if (wish === null) return { kind: 'none', block: true, alert: '내가 받고 싶은 점수를 골라주세요.', focus: el.wish };
        if (!g.now) return tooLow();
        return { kind: 'ok', html: `${W(wish)}${jo(wish, '을', '를')} 목표로 분석합니다.`, block: false };
    }
    if (cut === null) {
        return { kind: 'none', block: true, focus: el.cut,
                 alert: "지원 기관이 요구하는 최소 점수를 골라주세요. 없다면 '커트라인이 없거나 아직 몰라요'를 체크해주세요." };
    }

    const g1 = g.goals[0];                                                       // 목표1 = 커트라인
    const secRemain = g1.why === 'section_below' || g1.why === 'section_unknown'; // Overall 은 넘었고 영역이 남음
    const passedHtml = `커트라인 ${C(cut)}${jo(cut, '은', '는')} 이미 넘으셨어요. `;
    const overallHtml = `Overall ${C(cut)}${jo(cut, '은', '는')} 넘으셨어요. `;

    if (wish === null) {
        // 이미 넘긴 학생은 받고 싶은 점수가 필수
        if (g1.met && maxed) return { kind: 'passed', html: passedHtml + maxedHtml, block: false };
        if (g1.met) {
            return { kind: 'passed', html: passedHtml + '내가 받고 싶은 점수를 골라주세요.', block: true, focus: el.wish,
                     alert: `커트라인 ${fx(cut)}${jo(cut, '은', '는')} 이미 넘으셨어요. 내가 받고 싶은 점수를 골라주세요.` };
        }
        if (!same) {
            return { kind: 'none', block: true, focus: el.wish,
                     alert: "내가 받고 싶은 점수를 고르거나, '커트라인만 넘으면 돼요'를 체크해주세요." };
        }
        if (secRemain) return { kind: 'ok', html: overallHtml + '영역별 점수까지 넘는 것을 목표로 분석합니다.', block: false };
        return { kind: 'ok', html: `${C(cut)}${jo(cut, '을', '를')} 목표로 분석합니다.`, block: false };
    }
    if (g.wishIgnored) {
        return { kind: 'warn', html: `받고 싶은 점수는 ${C(cut)}보다 높게 골라주세요.`, block: true, focus: el.wish,
                 alert: `내가 받고 싶은 점수는 커트라인 ${fx(cut)}보다 높게 골라주세요.` };
    }
    if (!g.now) return tooLow();
    if (g1.met) return { kind: 'passed', html: passedHtml + `${W(wish)}${jo(wish, '을', '를')} 목표로 분석합니다.`, block: false };
    if (secRemain) return { kind: 'ok', html: overallHtml + `먼저 영역별 점수, 그다음 ${W(wish)} 순서로 분석합니다.`, block: false };
    return { kind: 'ok', html: `먼저 ${C(cut)}, 그다음 ${W(wish)} 순서로 분석합니다.`, block: false };
}

function renderRead(box, status, okIcon) {
    if (!box) return;
    if (!status.html) { box.className = 'tg-read none'; box.innerHTML = ''; return; }
    const icon = status.kind === 'passed' ? 'fa-check' : (status.kind === 'warn' ? 'fa-exclamation' : okIcon);
    box.className = 'tg-read ' + status.kind;
    box.innerHTML = `<span class="tg-ico"><i class="fas ${icon}"></i></span><div class="tg-say">${status.html}</div>`;
}

/** 6번 화면 상태 맞추기: 잠금, 고를 수 있는 점수, 영역별 칸, 안내 문장 */
function syncTargetUI() {
    const el = tgEls();
    if (!el.cut || !el.wish || !el.noCut || !el.same || !el.secOn) return;

    // 잠그면 값을 치워 두고 안내 글자를 보여준다. 다시 풀면 치워 둔 값을 되살린다.
    const setOff = (select, off, offText) => {
        if (off && !select.disabled) { select.dataset.kept = select.value; select.value = ''; }
        if (!off && select.disabled) { select.value = select.dataset.kept || ''; delete select.dataset.kept; }
        select.disabled = off;
        select.options[0].textContent = off ? offText : '선택해주세요';
    };
    const setCheckOff = (cb, off) => { cb.disabled = off; const l = cb.closest('label'); if (l) l.classList.toggle('dis', off); };

    const noCut = el.noCut.checked;
    setOff(el.cut, noCut, '커트라인 없음');

    // 이미 커트라인을 넘긴 학생은 '커트라인만 넘으면 돼요'를 고를 수 없다
    const first = (typeof targetGoal === 'function') ? targetGoal(readTargetInput().app).goals[0] : null;
    const passed = !noCut && !!first && first.kind === 'cutoff' && first.met;
    if (passed) el.same.checked = false;
    setCheckOff(el.same, noCut || passed);
    setOff(el.wish, !noCut && el.same.checked, '커트라인만 넘으면 됨');

    // 받고 싶은 점수는 커트라인보다, 그리고 현재 점수보다 높은 것만 고를 수 있다
    const cutV = noCut ? NaN : parseFloat(el.cut.value);
    const curLv = (typeof targetGoal === 'function') ? targetGoal(readTargetInput().app).current.level : null;
    const floor = Math.max(isNaN(cutV) ? -Infinity : cutV, curLv === null ? -Infinity : curLv);
    Array.from(el.wish.options).forEach(o => { if (o.value) o.disabled = parseFloat(o.value) <= floor; });
    if (el.wish.value && el.wish.selectedOptions[0] && el.wish.selectedOptions[0].disabled) el.wish.value = '';

    setCheckOff(el.secOn, noCut);
    if (el.secPanel) el.secPanel.style.display = (!noCut && el.secOn.checked) ? '' : 'none';

    renderRead(el.read, getTargetStatus(), 'fa-flag');
}

/** 수정 모드: 목표 점수의 체크박스 3개를 저장된 값에서 되살린다 */
function restoreTargetChecks(app) {
    const el = tgEls();
    if (!el.noCut || !el.same || !el.secOn) return;
    const has = (v) => v !== null && v !== undefined && v !== '';
    el.noCut.checked = !!app.no_target_score;
    el.secOn.checked = TG_SECTIONS.some(s => has(app[`target_${s}_new`]));
    // 받고 싶은 점수가 비어 있는 신청서(옛 신청서 포함)는 '커트라인만 넘으면 돼요'로 연다.
    // 이미 커트라인을 넘긴 경우는 syncTargetUI 가 체크를 풀어 점수를 고르게 한다.
    el.same.checked = !app.no_target_score && has(app.target_cutoff_new) && !has(app.target_wish_new);
}

// ----- 마감 기한 (7번) -----
function readDeadlineInput() {
    const sel = (name) => document.querySelector(`select[name="${name}"]`);
    const part = (name) => { const s = sel(name); return s && s.value ? parseInt(s.value, 10) : null; };
    const get = (p) => ({ y: part(p + '_year'), m: part(p + '_month'), d: part(p + '_day') });
    return { dl: get('submission_deadline'), pf: get('preferred_completion'), sel };
}

/** 7번의 지금 상태. 모양은 getTargetStatus 와 같다. */
function getDeadlineStatus() {
    const { dl, pf, sel } = readDeadlineInput();
    if (!sel('submission_deadline_year')) return { kind: 'none', block: false };

    // 기준일: 새 신청은 오늘, 수정은 신청한 날
    const editing = !!applicationState.appliedAt;
    const appliedRaw = applicationState.appliedAt;
    const base = editing ? new Date(/^\d+$/.test(String(appliedRaw)) ? Number(appliedRaw) : appliedRaw) : new Date();
    if (isNaN(base.getTime())) base.setTime(Date.now());
    base.setHours(0, 0, 0, 0);
    const firstDay = (o) => new Date(o.y, o.m - 1, o.d || 1);                          // 일을 안 고르면 그 달 1일
    const lastDay = (o) => o.d ? new Date(o.y, o.m - 1, o.d) : new Date(o.y, o.m, 0);  // 일을 안 고르면 그 달 말일
    const span = (d) => { const days = Math.round((d - base) / 864e5); return days < 14 ? days + '일' : '약 ' + Math.round(days / 7) + '주'; };
    const warn = (text, focusName) => ({ kind: 'warn', html: text, block: true, alert: text, focus: sel(focusName) });

    if (!dl.y || !dl.m) {
        return { kind: 'none', block: true, alert: '마지막으로 응시 가능한 시험일의 연도와 월을 골라주세요.',
                 focus: sel('submission_deadline_' + (dl.y ? 'month' : 'year')) };
    }
    if (lastDay(dl) < base) return warn('마지막 응시일이 이미 지난 날짜입니다. 연도를 확인해주세요.', 'submission_deadline_year');

    const pfAny = pf.y || pf.m || pf.d;
    if (pfAny && !(pf.y && pf.m)) {
        return warn('목표를 달성하고 싶은 시점은 연도와 월을 함께 골라주세요. 정하지 않았다면 모두 비워두세요.', 'preferred_completion_' + (pf.y ? 'month' : 'year'));
    }
    if (pfAny) {
        if (firstDay(pf) > lastDay(dl)) return warn('목표를 달성하고 싶은 시점은 마지막 응시일보다 늦을 수 없습니다.', 'preferred_completion_year');
        if (lastDay(pf) < base) return warn('목표를 달성하고 싶은 시점이 이미 지난 날짜입니다.', 'preferred_completion_year');
    }
    if (editing) return { kind: 'none', block: false };   // 남은 기간 문장은 새 신청 때만
    if (lastDay(dl).getTime() === base.getTime()) {
        return { kind: 'ok', block: false, html: '마지막 응시일이 <b class="tg-c">오늘</b>입니다.' };
    }
    if (pfAny) {
        // 희망 시점에 일을 안 골랐으면 그 달 말일로 보되, 마지막 응시일을 넘기지 않는다
        const pfEnd = new Date(Math.min(lastDay(pf).getTime(), lastDay(dl).getTime()));
        return { kind: 'ok', block: false,
                 html: `희망 시점까지 <b class="tg-w">${span(pfEnd)}</b>, 마지막 응시일까지 <b class="tg-c">${span(lastDay(dl))}</b> 남았습니다.` };
    }
    return { kind: 'ok', block: false, html: `마지막 응시일까지 <b class="tg-c">${span(lastDay(dl))}</b> 남았습니다.` };
}

/** 7번 화면 상태 맞추기: 그 달에 있는 날짜만 고를 수 있게 하고(11월 31일 방지), 안내 문장을 쓴다 */
function syncDeadlineUI() {
    const { sel } = readDeadlineInput();
    ['submission_deadline', 'preferred_completion'].forEach(p => {
        const y = sel(p + '_year'), m = sel(p + '_month'), d = sel(p + '_day');
        if (!y || !m || !d) return;
        const days = (y.value && m.value) ? new Date(parseInt(y.value, 10), parseInt(m.value, 10), 0).getDate() : 31;
        const keep = (d.value && parseInt(d.value, 10) <= days) ? d.value : '';
        if (d.options.length - 1 !== days) {
            while (d.options.length > 1) d.remove(d.options.length - 1);
            for (let day = 1; day <= days; day++) {
                const o = document.createElement('option');
                o.value = String(day).padStart(2, '0');
                o.textContent = day + '일';
                d.appendChild(o);
            }
        }
        d.value = keep;
    });
    const status = getDeadlineStatus();
    renderRead(document.getElementById('deadlineRead'), status.kind === 'none' ? { kind: 'none' } : status, 'fa-calendar');
}

/** 6·7번 연결: 값이 바뀔 때마다 화면 상태와 안내 문장을 다시 맞춘다 */
function setupTargetAndDeadline() {
    const form = document.getElementById('applicationForm');
    if (!form) return;
    form.addEventListener('change', (e) => {
        // 영역별 체크를 풀면 적어 둔 영역 점수도 비운다
        if (e.target && e.target.id === 'targetSecOn' && !e.target.checked) {
            tgEls().secs.forEach(s => { if (s) s.value = ''; });
        }
        syncTargetUI();
        syncDeadlineUI();
    });
    // 3번에서 적는 현재 점수가 바뀌면 안내 문장도 바뀐다
    form.addEventListener('input', (e) => {
        if (e.target && /^score_/.test(e.target.name || '')) syncTargetUI();
    });
    document.querySelectorAll('.version-tab').forEach(tab => tab.addEventListener('click', () => setTimeout(syncTargetUI, 0)));
    syncTargetUI();
    syncDeadlineUI();
}

// ===== 환불 계좌: 은행/증권사 목록 (브랜드색 원형 배지) =====
const BANK_LIST = [
    // 은행
    { name: '국민은행', short: '국', color: '#FFB600', group: '은행' },
    { name: '신한은행', short: '신', color: '#1B4298', group: '은행' },
    { name: '우리은행', short: '우', color: '#0067AC', group: '은행' },
    { name: '하나은행', short: '하', color: '#008485', group: '은행' },
    { name: '농협은행', short: 'NH', color: '#19A63B', group: '은행' },
    { name: '기업은행', short: '기', color: '#00539B', group: '은행' },
    { name: 'SC제일은행', short: 'SC', color: '#1D8649', group: '은행' },
    { name: '한국씨티은행', short: '씨', color: '#003C71', group: '은행' },
    { name: '산업은행(KDB)', short: 'KDB', color: '#003DA5', group: '은행' },
    { name: '수협은행', short: '수', color: '#0086CB', group: '은행' },
    { name: 'iM뱅크(대구)', short: 'iM', color: '#00B8A9', group: '은행' },
    { name: '부산은행', short: '부', color: '#D6002E', group: '은행' },
    { name: '경남은행', short: '경', color: '#E4002B', group: '은행' },
    { name: '광주은행', short: '광', color: '#0075C1', group: '은행' },
    { name: '전북은행', short: '전', color: '#003876', group: '은행' },
    { name: '제주은행', short: '제', color: '#1552A0', group: '은행' },
    { name: '케이뱅크', short: 'K', color: '#1B2C55', group: '은행' },
    { name: '카카오뱅크', short: '카', color: '#FEE500', group: '은행' },
    { name: '토스뱅크', short: '토', color: '#0064FF', group: '은행' },
    { name: '새마을금고', short: 'MG', color: '#009FDA', group: '은행' },
    { name: '신협', short: '신협', color: '#0072BC', group: '은행' },
    { name: '우체국', short: '우체', color: '#DA291C', group: '은행' },
    { name: '저축은행', short: 'SB', color: '#00A650', group: '은행' },
    { name: '산림조합', short: '산림', color: '#0B6B3A', group: '은행' },
    { name: 'HSBC은행', short: 'HS', color: '#DB0011', group: '은행' },
    { name: '도이치은행', short: '도', color: '#0018A8', group: '은행' },
    { name: 'JP모간체이스은행', short: 'JP', color: '#005EB8', group: '은행' },
    { name: 'BNP파리바은행', short: 'BNP', color: '#008859', group: '은행' },
    { name: '중국은행', short: '중', color: '#C7000B', group: '은행' },
    { name: '중국공상은행', short: '공상', color: '#C7000B', group: '은행' },
    { name: '중국건설은행', short: '건설', color: '#005BAC', group: '은행' },
    { name: '뱅크오브아메리카', short: 'BA', color: '#E31837', group: '은행' },
    // 증권 (CMA)
    { name: '미래에셋증권', short: '미래', color: '#FF6600', group: '증권' },
    { name: '삼성증권', short: '삼성', color: '#1428A0', group: '증권' },
    { name: 'NH투자증권', short: 'NH', color: '#19A63B', group: '증권' },
    { name: 'KB증권', short: 'KB', color: '#736A5F', group: '증권' },
    { name: '키움증권', short: '키움', color: '#C8102E', group: '증권' },
    { name: '한국투자증권', short: '한투', color: '#6E4A2E', group: '증권' },
    { name: '신한투자증권', short: '신한', color: '#1B4298', group: '증권' },
    { name: '하나증권', short: '하나', color: '#008485', group: '증권' },
    { name: '메리츠증권', short: '메', color: '#ED1C24', group: '증권' },
    { name: '대신증권', short: '대신', color: '#00A94F', group: '증권' },
    { name: '유안타증권', short: '유안', color: '#0067B1', group: '증권' },
    { name: '유진투자증권', short: '유진', color: '#ED1C24', group: '증권' },
    { name: '신영증권', short: '신영', color: '#00843D', group: '증권' },
    { name: '교보증권', short: '교보', color: '#00693C', group: '증권' },
    { name: 'SK증권', short: 'SK', color: '#EA002C', group: '증권' },
    { name: '현대차증권', short: '현대', color: '#002C5F', group: '증권' },
    { name: '부국증권', short: '부국', color: '#1B3A6B', group: '증권' },
    { name: 'DB증권', short: 'DB', color: '#009639', group: '증권' },
    { name: 'LS증권', short: 'LS', color: '#003A70', group: '증권' },
    { name: '케이프투자증권', short: '케이', color: '#C8102E', group: '증권' },
    { name: '우리투자증권', short: '우리', color: '#0067AC', group: '증권' },
    { name: '상상인증권', short: '상상', color: '#00A99D', group: '증권' },
    { name: '한화투자증권', short: '한화', color: '#F37021', group: '증권' },
    { name: '다올투자증권', short: '다올', color: '#111111', group: '증권' },
    { name: 'BNK투자증권', short: 'BNK', color: '#E4002B', group: '증권' },
    { name: '카카오페이증권', short: '페이', color: '#FEE500', group: '증권' },
    { name: 'IBK투자증권', short: 'IBK', color: '#00539B', group: '증권' },
    { name: '토스증권', short: '토스', color: '#0064FF', group: '증권' },
    { name: 'iM증권', short: 'iM', color: '#00B8A9', group: '증권' }
];

// 배지 배경 밝기에 따라 글자색(검정/흰색) 결정
function bankBadgeTextColor(hex) {
    const c = hex.replace('#', '');
    const r = parseInt(c.substr(0, 2), 16);
    const g = parseInt(c.substr(2, 2), 16);
    const b = parseInt(c.substr(4, 2), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return lum > 0.62 ? '#3d3d3d' : '#ffffff';
}

// 배지 글자 길이에 따른 폰트 크기
function bankBadgeFontSize(short) {
    if (short.length >= 3) return '8px';
    if (short.length === 2) return '11px';
    return '14px';
}

// 배지 HTML
function bankBadgeHTML(bank) {
    return `<span class="bank-badge" style="background:${bank.color};color:${bankBadgeTextColor(bank.color)};font-size:${bankBadgeFontSize(bank.short)}">${bank.short}</span>`;
}

// 은행 선택 드롭다운 설정
function setupBankSelector() {
    const wrap = document.getElementById('bankSelect');
    const trigger = document.getElementById('bankTrigger');
    const panel = document.getElementById('bankPanel');
    const content = document.getElementById('bankTriggerContent');
    const listEl = document.getElementById('bankList');
    const searchEl = document.getElementById('bankSearch');
    const emptyEl = document.getElementById('bankEmpty');
    const hiddenInput = document.getElementById('bankNameInput');
    if (!wrap || !trigger || !panel || !listEl || !hiddenInput) return;

    // 목록 렌더 (검색어 필터 + 그룹 구분)
    function renderList(query) {
        const q = (query || '').trim().toLowerCase().replace(/\s+/g, '');
        const filtered = BANK_LIST.filter(b => {
            if (!q) return true;
            return b.name.toLowerCase().replace(/\s+/g, '').includes(q)
                || b.short.toLowerCase().includes(q);
        });

        listEl.innerHTML = '';
        if (filtered.length === 0) {
            emptyEl.hidden = false;
            return;
        }
        emptyEl.hidden = true;

        let lastGroup = null;
        filtered.forEach(bank => {
            if (bank.group !== lastGroup) {
                lastGroup = bank.group;
                const gl = document.createElement('li');
                gl.className = 'bank-group-label';
                gl.setAttribute('aria-hidden', 'true');
                gl.textContent = bank.group;
                listEl.appendChild(gl);
            }
            const li = document.createElement('li');
            li.className = 'bank-item';
            li.setAttribute('role', 'option');
            li.dataset.name = bank.name;
            li.innerHTML = `${bankBadgeHTML(bank)}<span class="bank-item-name">${bank.name}</span>`;
            if (hiddenInput.value === bank.name) li.classList.add('active');
            li.addEventListener('click', () => selectBank(bank));
            listEl.appendChild(li);
        });
    }

    function selectBank(bank) {
        hiddenInput.value = bank.name;
        content.innerHTML = `${bankBadgeHTML(bank)}<span class="bank-trigger-name">${bank.name}</span>`;
        closePanel();
    }

    function openPanel() {
        panel.hidden = false;
        wrap.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
        searchEl.value = '';
        renderList('');
        setTimeout(() => searchEl.focus(), 0);
    }

    function closePanel() {
        panel.hidden = true;
        wrap.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
    }

    trigger.addEventListener('click', () => {
        if (panel.hidden) openPanel();
        else closePanel();
    });

    searchEl.addEventListener('input', () => renderList(searchEl.value));
    searchEl.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closePanel(); trigger.focus(); }
    });

    // 바깥 클릭 시 닫기
    document.addEventListener('click', (e) => {
        if (!wrap.contains(e.target)) closePanel();
    });

    // 계좌번호 하이픈/문자 실시간 제거 + 경고
    const acct = document.getElementById('accountNumberInput');
    const hint = document.getElementById('accountHint');
    if (acct && hint) {
        const defaultMsg = '‘-’(하이픈) 없이 숫자만 입력해주세요.';
        let warnTimer = null;
        acct.addEventListener('input', () => {
            if (/[^0-9]/.test(acct.value)) {
                acct.value = acct.value.replace(/[^0-9]/g, '');
                hint.textContent = '‘-’ 없이 숫자만 입력할 수 있어요. 자동으로 지웠어요.';
                hint.classList.add('warn');
                clearTimeout(warnTimer);
                warnTimer = setTimeout(() => {
                    hint.textContent = defaultMsg;
                    hint.classList.remove('warn');
                }, 2500);
            }
        });
    }
}

// 수정 모드: 저장된 값으로 은행 선택 트리거 표시를 복원
function restoreBankSelection(app) {
    const hiddenInput = document.getElementById('bankNameInput');
    const content = document.getElementById('bankTriggerContent');
    if (!hiddenInput || !content) return;

    let bankName = app.bank_name || null;
    let accountNumber = app.account_number || null;
    let accountHolder = app.account_holder || null;

    // 새 컬럼이 비어있고 구버전 합친 문자열만 있으면 최선 파싱
    if (!bankName && !accountNumber && !accountHolder && app.bank_account) {
        const raw = String(app.bank_account).trim();
        const matched = BANK_LIST.find(b => raw.startsWith(b.name) || raw.includes(b.name));
        if (matched) {
            bankName = matched.name;
            const rest = raw.replace(matched.name, '').trim().split(/\s+/);
            const numToken = rest.find(t => /\d/.test(t));
            if (numToken) accountNumber = numToken.replace(/[^0-9]/g, '');
            const holderToken = rest.filter(t => !/\d/.test(t)).join(' ').trim();
            if (holderToken) accountHolder = holderToken;
        }
    }

    if (bankName) {
        const bank = BANK_LIST.find(b => b.name === bankName);
        hiddenInput.value = bankName;
        if (bank) {
            content.innerHTML = `${bankBadgeHTML(bank)}<span class="bank-trigger-name">${bank.name}</span>`;
        } else {
            content.innerHTML = `<span class="bank-trigger-name">${bankName}</span>`;
        }
    }

    const acctNumInput = document.getElementById('accountNumberInput');
    const acctHolderInput = document.getElementById('accountHolderInput');
    if (acctNumInput && accountNumber) acctNumInput.value = accountNumber;
    if (acctHolderInput && accountHolder) acctHolderInput.value = accountHolder;
}

document.addEventListener('DOMContentLoaded', async function() {
    const userData = JSON.parse(localStorage.getItem('iontoefl_user') || 'null');
    const urlParams = new URLSearchParams(window.location.search);
    const editId = urlParams.get('edit');

    // 기존 신청 수정은 로그인과 기존 소유권 확인을 그대로 요구한다.
    if (editId && !userData) {
        const returnPath = `application-form.html?edit=${encodeURIComponent(editId)}`;
        window.location.href = 'login.html?redirect=' + encodeURIComponent(returnPath);
        return;
    }

    applicationState.user = userData;
    applicationState.isAnonymous = !userData;
    setupAccountFields(userData, Boolean(editId));

    // 신규 로그인 회원은 기존 신청 확인이 끝난 뒤에만 제출할 수 있다.
    if (userData && !editId) {
        const mayContinue = await guardFormAccess(userData);
        if (!mayContinue) return;
    }

    // Setup conditional field visibility handlers
    setupConditionalFields();
    
    // Setup score total calculation
    setupScoreTotalCalculation();

    // Privacy policy modal
    setupPrivacyModal();
    setupTermsModal();
    loadTermsContent();

    // Form submission
    setupFormSubmission();

    // Setup date dropdowns
    setupDateDropdowns();

    // 목표 점수 · 마감 기한: 화면 상태와 안내 문장
    setupTargetAndDeadline();

    // 환불 계좌 — 은행 선택 드롭다운 + 계좌번호 하이픈 처리
    setupBankSelector();

    // 재시작(수강 2) 모드: 안내 띠 + 수강 1에서 주소·계좌 미리 채움
    if (applicationState.restartOf) applyRestartMode(applicationState.restartOf);

    // 픽스데이 진행 중이면 머리 안내 한 줄 + 스라첨삭 칸 문구(재시작 신청서는 픽스데이 대상이 아니라 그대로)
    applyFixdayFormNotes();

    // 초기 상태: 비활성 탭의 required 해제
    cleanupInactiveTabRequired();

    // 편집 모드 확인 (URL 파라미터 ?edit=ID)
    if (editId) {
        initEditMode(editId);
    } else {
        // 새 신청서 작성 시에만 자동 저장
        setupAutoSave();
    }
});

/**
 * 폼 접근 권한 가드
 * - 관리자: 통과
 * - 편집 모드(?edit=): 본인 신청서 수정이므로 통과
 * - 이미 내벨업챌린지 신청서 제출: 본인 신청 현황으로
 * - 그 외 로그인 회원: 통과 (입문서 미수령자도 URL 직접 진입 시 작성 허용.
 *   신청 CTA는 common.js가 입문서 퍼널로 재작성하므로 일반 동선에는 노출되지 않는다.)
 * 조회 실패 시에는 막지 않는다(사용성 우선).
 */
async function guardFormAccess(userData) {
    if (userData.role === 'admin') return true;

    const editId = new URLSearchParams(window.location.search).get('edit');

    try {
        const result = await supabaseAPI.query('applications', {
            'email': `eq.${userData.email}`,
            'deleted': 'neq.true',
            'withdrawn_at': 'is.null',
            'limit': '100'
        });
        const apps = (result || []).filter(a => a.deleted !== true && a.deleted !== 'true');
        const challengeApp = apps.find(a => a.application_type !== 'book_only');

        // 편집 모드는 본인 챌린지 신청서 수정 → 통과
        if (editId) return true;

        // 재시작(수강 2, 2026-10-16): 대표가 허용한 수강 1 신청서가 있고 아직 수강 2가 없으면 새 신청서 작성 통과.
        //   브라우저에 남은 옛 임시저장(수강 1 번호를 들고 있음)은 반드시 비우고 새 번호로 시작한다.
        const challengeApps = apps.filter(a => a.application_type !== 'book_only')
            .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
        const hasEnrollment2 = challengeApps.some(a => Number(a.enrollment_no) >= 2);
        const restartSource = !hasEnrollment2 ? challengeApps.find(a => a.restart_allowed_at && !a.superseded_by) : null;
        if (challengeApp && restartSource) {
            applicationState.draftKey = getUserDraftKey(userData);
            clearApplicationDraft();
            try { localStorage.removeItem(`iontoefl_form_draft_${userData.email}`); } catch (e) { /* 무시 */ }
            applicationState.restartOf = restartSource;
            console.log('[restart] 수강 2 작성 모드 — 수강 1:', restartSource.id);
            return true;
        }

        // 이미 챌린지 신청서를 제출한 경우 → 본인 신청 현황으로(가장 최근 것)
        if (challengeApp) {
            const latest = challengeApps[0] || challengeApp;
            applicationState.draftKey = getUserDraftKey(userData);
            clearApplicationDraft();
            alert('이미 내벨업챌린지 신청서를 제출하셨습니다.\n내 신청 현황으로 이동합니다.');
            window.location.href = `application-detail.html?id=${latest.id}`;
            return false;
        }
        // 그 외 로그인 회원 → 통과 (입문서 미수령자 포함, URL 직접 진입 허용)
    } catch (e) {
        console.warn('폼 접근 권한 확인 실패:', e);
    }
    return true;
}

function setupAccountFields(userData, editing) {
    const signupOnly = document.querySelectorAll('.signup-only');
    const nameInput = document.getElementById('applicantName');
    const emailInput = document.getElementById('applicantEmail');
    const phoneInput = document.getElementById('applicantPhone');

    if (userData || editing) {
        signupOnly.forEach(el => { el.style.display = 'none'; });
        signupOnly.forEach(el => el.querySelectorAll('input').forEach(input => {
            input.required = false;
            input.disabled = true;
        }));
        clearAccountPasswordConfirmation();
        if (emailVerify) emailVerify.release();   // 계정 생성 직후 로그인 전환: 제출 버튼 잠금 해제
    } else {
        signupOnly.forEach(el => { el.style.display = ''; });
        setupNicknameCheck();
        setupEmailCheck();
        setupPhoneFormat();
        setupAccountPasswordConfirmation();
        if (!emailVerify) {
            emailVerify = EmailVerify.mount({
                form: document.getElementById('applicationForm'),
                emailInput: emailInput,
                container: document.getElementById('emailVerifyBox')
            });
        }
    }

    if (userData && !editing) {
        nameInput.value = userData.name || '';
        emailInput.value = userData.email || '';
        phoneInput.value = userData.phone || '';
        [nameInput, emailInput, phoneInput].forEach(input => {
            input.readOnly = true;
            input.classList.add('account-locked');
        });
    }

    const loginLink = document.getElementById('applicationLoginLink');
    if (loginLink) {
        loginLink.addEventListener('click', function(event) {
            event.preventDefault();
            saveDraftNow();
            sessionStorage.setItem(APPLICATION_DRAFT_HANDOFF_KEY, '1');
            window.location.href = APPLICATION_LOGIN_REDIRECT;
        });
    }
}

function updateAccountPasswordConfirmation() {
    const passwordInput = document.getElementById('accountPassword');
    const confirmInput = document.getElementById('accountPasswordConfirm');
    const status = document.getElementById('accountPasswordConfirmStatus');
    if (!passwordInput || !confirmInput || !status) return;

    const confirmation = confirmInput.value;
    const matches = confirmation !== '' && confirmation === passwordInput.value;
    confirmInput.setCustomValidity(confirmation && !matches ? '비밀번호가 일치하지 않습니다.' : '');
    status.classList.remove('match', 'mismatch');

    if (!confirmation) {
        status.textContent = '';
    } else if (matches) {
        status.textContent = '비밀번호가 일치해요.';
        status.classList.add('match');
    } else {
        status.textContent = '비밀번호가 일치하지 않아요.';
        status.classList.add('mismatch');
    }
}

function setupAccountPasswordConfirmation() {
    const passwordInput = document.getElementById('accountPassword');
    const confirmInput = document.getElementById('accountPasswordConfirm');
    if (!passwordInput || !confirmInput) return;
    passwordInput.addEventListener('input', updateAccountPasswordConfirmation);
    confirmInput.addEventListener('input', updateAccountPasswordConfirmation);
    updateAccountPasswordConfirmation();
}

function clearAccountPasswordConfirmation() {
    const confirmInput = document.getElementById('accountPasswordConfirm');
    const status = document.getElementById('accountPasswordConfirmStatus');
    if (confirmInput) confirmInput.setCustomValidity('');
    if (status) {
        status.textContent = '';
        status.classList.remove('match', 'mismatch');
    }
}

function sanitizeNickname(input) {
    input.value = input.value.replace(/[^가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z0-9]/g, '');
}

function setupNicknameCheck() {
    const input = document.getElementById('accountNickname');
    if (!input) return;
    input.addEventListener('compositionstart', () => { nicknameComposing = true; });
    input.addEventListener('compositionend', event => {
        nicknameComposing = false;
        sanitizeNickname(event.target);
        scheduleNicknameCheck(event.target.value.trim());
    });
    input.addEventListener('input', event => {
        if (!nicknameComposing) sanitizeNickname(event.target);
        scheduleNicknameCheck(event.target.value.trim());
    });
}

function scheduleNicknameCheck(value) {
    const status = document.getElementById('nicknameStatus');
    applicationState.nicknameAvailable = false;
    applicationState.checkedNickname = '';
    clearTimeout(nicknameCheckTimer);
    if (value.length < 2) {
        status.textContent = '';
        return;
    }
    status.textContent = '확인 중...';
    status.style.color = '#94a3b8';
    nicknameCheckTimer = setTimeout(async () => {
        try {
            const rows = await supabaseAPI.query('users', { nickname: `eq.${value}`, limit: '1' });
            const current = document.getElementById('accountNickname').value.trim();
            if (current !== value) return;
            applicationState.checkedNickname = value;
            applicationState.nicknameAvailable = !rows || rows.length === 0;
            status.textContent = applicationState.nicknameAvailable ? '사용 가능' : '이미 사용 중';
            status.style.color = applicationState.nicknameAvailable ? '#22c55e' : '#ef4444';
        } catch (error) {
            console.warn('닉네임 중복 확인 실패:', error);
            if (document.getElementById('accountNickname').value.trim() === value) status.textContent = '';
        }
    }, 400);
}

function escapeIlike(value) {
    return value.replace(/[\\%_]/g, '\\$&');
}

function setupEmailCheck() {
    const input = document.getElementById('applicantEmail');
    if (!input) return;
    input.addEventListener('input', event => scheduleEmailCheck(event.target.value.trim()));
}

function scheduleEmailCheck(value) {
    const status = document.getElementById('emailStatus');
    applicationState.emailAvailable = false;
    applicationState.checkedEmail = '';
    clearTimeout(emailCheckTimer);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
        status.textContent = '';
        return;
    }
    status.textContent = '확인 중...';
    status.style.color = '#94a3b8';
    emailCheckTimer = setTimeout(async () => {
        try {
            const rows = await supabaseAPI.query('users', { email: `ilike.${escapeIlike(value)}`, limit: '1' });
            const current = document.getElementById('applicantEmail').value.trim();
            if (current !== value) return;
            applicationState.checkedEmail = value;
            applicationState.emailAvailable = !rows || rows.length === 0;
            status.textContent = applicationState.emailAvailable ? '사용 가능' : '이미 가입됨 · 로그인 필요';
            status.style.color = applicationState.emailAvailable ? '#22c55e' : '#ef4444';
        } catch (error) {
            console.warn('이메일 중복 확인 실패:', error);
            if (document.getElementById('applicantEmail').value.trim() === value) status.textContent = '';
        }
    }, 400);
}

function setupPhoneFormat() {
    const input = document.getElementById('applicantPhone');
    if (!input) return;
    input.addEventListener('input', event => {
        const value = event.target.value.replace(/[^0-9]/g, '').slice(0, 11);
        if (value.length <= 3) event.target.value = value;
        else if (value.length <= 7) event.target.value = `${value.slice(0, 3)}-${value.slice(3)}`;
        else event.target.value = `${value.slice(0, 3)}-${value.slice(3, 7)}-${value.slice(7)}`;
    });
}

// Setup conditional field visibility
function setupConditionalFields() {
    
    // Occupation - no longer needed (changed to text input)
    
    // TOEFL score section - Show/Hide based on yes/no
    const toeflScoreRadios = document.querySelectorAll('input[name="has_toefl_score"]');
    const toeflScoreSection = document.getElementById('toeflScoreSection');
    const writingSection = document.getElementById('writingSection');
    
    toeflScoreRadios.forEach(radio => {
        radio.addEventListener('change', function() {
            const scoreHistory = document.querySelector('textarea[name="score_history"]');
            if (this.value === 'yes') {
                // Has score - show score section, hide writing section
                toeflScoreSection.style.display = 'block';
                writingSection.style.display = 'none';
                
                // Make writing fields optional
                document.querySelector('textarea[name="writing_sample_1"]').required = false;
                document.querySelector('textarea[name="writing_sample_2"]').required = false;

                // 점수 관련 상세 설명 필수
                if (scoreHistory) scoreHistory.required = true;

                // 현재 토플 점수 총점은 required 설정하지 않음 (validateForm에서 커스텀 검증)
            } else {
                // No score - hide score section, show writing section
                toeflScoreSection.style.display = 'none';
                writingSection.style.display = 'block';
                
                // Make writing fields required
                document.querySelector('textarea[name="writing_sample_1"]').required = true;
                document.querySelector('textarea[name="writing_sample_2"]').required = true;
                
                // Remove ALL score field requirements
                const scoreInputs = toeflScoreSection.querySelectorAll('input');
                scoreInputs.forEach(input => input.required = false);

                // 점수 관련 상세 설명 required 해제
                if (scoreHistory) scoreHistory.required = false;
            }
        });
    });

    // Tab system for score version
    const scoreTabs = document.querySelectorAll('[data-tab="old-score"], [data-tab="new-score"]');
    scoreTabs.forEach(tab => {
        tab.addEventListener('click', function() {
            const tabName = this.getAttribute('data-tab');
            const isOld = tabName === 'old-score';
            
            // Update tabs
            scoreTabs.forEach(t => t.classList.remove('active'));
            this.classList.add('active');
            
            // Update hidden input
            document.querySelector('input[name="score_version"]').value = isOld ? 'old' : 'new';
            
            // Show/hide sections
            document.getElementById('oldScoreSection').classList.toggle('active', isOld);
            document.getElementById('newScoreSection').classList.toggle('active', !isOld);
            
            // Update required fields - 활성 탭의 총점만 필수, 비활성 탭은 모두 해제
            const oldTotal = document.querySelector('input[name="score_total_old"]');
            const newTotal = document.querySelector('input[name="score_total_new"]');
            
            // 모든 점수 필드 required 해제 (validateForm에서 커스텀 검증)
            const oldAllInputs = document.getElementById('oldScoreSection').querySelectorAll('input');
            const newAllInputs = document.getElementById('newScoreSection').querySelectorAll('input');
            oldAllInputs.forEach(input => input.required = false);
            newAllInputs.forEach(input => input.required = false);
        });
    });

    // Tab system for target version
    const targetTabs = document.querySelectorAll('[data-tab="old-target"], [data-tab="new-target"]');
    targetTabs.forEach(tab => {
        tab.addEventListener('click', function() {
            const tabName = this.getAttribute('data-tab');
            const isOld = tabName === 'old-target';
            
            // Update tabs
            targetTabs.forEach(t => t.classList.remove('active'));
            this.classList.add('active');
            
            // Update hidden input
            const targetVersionInput = document.querySelector('input[name="target_version"]');
            if (targetVersionInput) {
                targetVersionInput.value = isOld ? 'old' : 'new';
            }
            
            // Show/hide sections
            document.getElementById('oldTargetSection').classList.toggle('active', isOld);
            document.getElementById('newTargetSection').classList.toggle('active', !isOld);
            
            // 비활성 탭의 모든 required 해제
            const oldTargetInputs = document.getElementById('oldTargetSection').querySelectorAll('input, select');
            const newTargetInputs = document.getElementById('newTargetSection').querySelectorAll('input, select');
            oldTargetInputs.forEach(input => input.required = false);
            newTargetInputs.forEach(input => input.required = false);
        });
    });

    // Format new TOEFL score inputs to always show .0 for whole numbers
    // (목표 점수 필드는 드롭다운으로 바뀌어 포맷팅 불필요 — 현재 점수 필드만)
    const newScoreInputs = document.querySelectorAll('input[name="score_reading_new"], input[name="score_listening_new"], input[name="score_writing_new"], input[name="score_speaking_new"], input[name="score_total_new"]');
    
    newScoreInputs.forEach(input => {
        input.addEventListener('blur', function() {
            if (this.value && !this.value.includes('.')) {
                // If it's a whole number without decimal, add .0
                this.value = parseFloat(this.value).toFixed(1);
            } else if (this.value && this.value.includes('.')) {
                // Ensure it's formatted to 1 decimal place
                this.value = parseFloat(this.value).toFixed(1);
            }
        });
        
        input.addEventListener('change', function() {
            if (this.value && !this.value.includes('.')) {
                this.value = parseFloat(this.value).toFixed(1);
            } else if (this.value && this.value.includes('.')) {
                this.value = parseFloat(this.value).toFixed(1);
            }
        });
    });

    // Referral from friend
    const referralFriendRadios = document.querySelectorAll('input[name="referral_from_friend"]');
    const referralFriendNameGroup = document.getElementById('referralFriendNameGroup');
    const referralFriendNameInput = document.querySelector('input[name="referral_friend_name"]');
    const referralFriendNameStar = document.getElementById('referralFriendNameStar');

    if (referralFriendRadios.length > 0) {
        referralFriendRadios.forEach(radio => {
            radio.addEventListener('change', function() {
                if (this.value === 'yes') {
                    referralFriendNameGroup.style.display = 'block';
                    if (referralFriendNameInput) {
                        referralFriendNameInput.required = true;
                        referralFriendNameInput.placeholder = '추천인 성함';
                    }
                    if (referralFriendNameStar) {
                        referralFriendNameStar.style.display = 'inline';
                    }
                } else {
                    referralFriendNameGroup.style.display = 'none';
                    if (referralFriendNameInput) {
                        referralFriendNameInput.required = false;
                        referralFriendNameInput.placeholder = '추천인 성함 (선택)';
                    }
                    if (referralFriendNameStar) {
                        referralFriendNameStar.style.display = 'none';
                    }
                }
            });
        });
    }

    // 호주 직접제출 라디오 → 희망 프로그램 자동 연동 (자동 채움, 학생이 수정 가능)
    const auNzRadios = document.querySelectorAll('input[name="is_au_nz_direct_submit"]');
    const preferredProgramSelect = document.querySelector('select[name="preferred_program"]');
    if (auNzRadios.length > 0 && preferredProgramSelect) {
        auNzRadios.forEach(radio => {
            radio.addEventListener('change', function() {
                preferredProgramSelect.value = (this.value === 'yes')
                    ? '내벨업챌린지 Australia'
                    : '내벨업챌린지';
            });
        });
    }
}

// Setup Score Total Calculation (직접 기입 방식 - 자동계산 없음)
function setupScoreTotalCalculation() {
    // 총점 직접 입력 방식이므로 별도 계산 로직 불필요
}

// 비활성 탭의 모든 required 해제
function cleanupInactiveTabRequired() {
    const sections = ['oldScoreSection', 'newScoreSection', 'oldTargetSection', 'newTargetSection'];
    sections.forEach(id => {
        const section = document.getElementById(id);
        if (section && !section.classList.contains('active')) {
            section.querySelectorAll('input[required], select[required]').forEach(input => {
                input.required = false;
            });
        }
    });
}

// Setup privacy policy modal
function setupPrivacyModal() {
    const privacyModal = document.getElementById('privacyModal');
    const privacyPolicyLink = document.getElementById('privacyPolicyLink');
    const closePrivacyModal = document.getElementById('closePrivacyModal');

    privacyPolicyLink.addEventListener('click', function(e) {
        e.preventDefault();
        privacyModal.style.display = 'block';
    });

    closePrivacyModal.addEventListener('click', function() {
        privacyModal.style.display = 'none';
    });

    window.addEventListener('click', function(e) {
        if (e.target === privacyModal) {
            privacyModal.style.display = 'none';
        }
    });
}

// 편집 모드 초기화
async function initEditMode(appId) {
    isEditMode = true;
    editApplicationId = appId;

    // UI 변경: 상단에 수정 중 배너 표시
    const formHeader = document.querySelector('.form-header');
    if (formHeader) {
        const editBanner = document.createElement('div');
        editBanner.id = 'editModeBanner';
        editBanner.style.cssText = 'background: linear-gradient(135deg, #fef3c7, #fde68a); border: 1px solid #f59e0b; border-radius: 10px; padding: 14px 20px; margin-bottom: 20px; display: flex; align-items: center; gap: 12px;';
        editBanner.innerHTML = `
            <i class="fas fa-pen-to-square" style="color: #d97706; font-size: 20px;"></i>
            <div>
                <strong style="color: #92400e; font-size: 15px;">신청서 수정 모드</strong>
                <p style="color: #a16207; font-size: 13px; margin: 2px 0 0 0;">기존에 제출한 내용을 수정하고 있습니다. 수정 후 하단의 "수정하기" 버튼을 눌러주세요.</p>
            </div>
        `;
        formHeader.insertAdjacentElement('afterend', editBanner);
    }

    // 버튼 변경: 제출 → 수정하기
    const submitBtn = document.querySelector('button[type="submit"]');
    if (submitBtn) {
        submitBtn.innerHTML = '<i class="fas fa-check"></i> 수정하기';
    }

    // 페이지 타이틀 변경
    document.title = '신청서 수정 - 이온토플';
    const formTitle = document.querySelector('.form-header h1');
    if (formTitle) {
        formTitle.textContent = '신청서 수정';
    }

    // 기존 데이터 불러오기
    try {
        const app = await supabaseAPI.getById('applications', appId);
        if (!app) {
            alert('신청서를 찾을 수 없습니다.');
            window.location.href = 'application.html';
            return;
        }

        // 본인 신청서인지 확인 (관리자는 모든 신청서 수정 가능)
        const userData = JSON.parse(localStorage.getItem('iontoefl_user') || 'null');
        if (!userData || (userData.role !== 'admin' && app.email !== userData.email)) {
            alert('본인의 신청서만 수정할 수 있습니다.');
            window.location.href = 'application.html';
            return;
        }

        // 개별분석 등록 여부 확인 (관리자는 수정 가능)
        if (userData.role !== 'admin' && app.analysis_status && app.analysis_content) {
            alert('개별분석이 이미 등록되어 수정할 수 없습니다.');
            window.location.href = 'application.html';
            return;
        }

        // 폼에 데이터 채우기
        populateFormData(app);

        // 재시작(수강 2) 신청서를 고칠 때도 같은 숨김·필수 완화(안 하면 빈 필수 칸 때문에 저장이 막힘)
        if (typeof isRestartApp === 'function' && isRestartApp(app)) applyRestartFormLayout();

    } catch (error) {
        console.error('Failed to load application for editing:', error);
        alert('신청서 데이터를 불러오는 데 실패했습니다.');
        window.location.href = 'application.html';
    }
}

// 기존 데이터로 폼 채우기
function populateFormData(app) {
    const form = document.getElementById('applicationForm');
    if (!form) return;

    // 텍스트/이메일/tel 입력 필드
    const textFields = [
        'application_title', 'name', 'phone', 'email', 'address',
        'account_number', 'account_holder',
        'occupation', 'score_history', 'current_study_method',
        'target_note', 'toefl_reason_detail', 'memorable_blog_content',
        'preferred_program', 'preferred_correction', 'program_note',
        'give_up_plan', 'tell_plan',
        'referral_search_keyword', 'referral_social_media', 'referral_friend_name',
        'referral_other', 'additional_notes'
    ];

    textFields.forEach(field => {
        const input = form.querySelector(`[name="${field}"]`);
        if (input && app[field] !== null && app[field] !== undefined) {
            input.value = app[field];
        }
    });

    // 숫자 입력 필드 (점수)
    const numberFields = [
        'score_reading_old', 'score_listening_old', 'score_speaking_old', 'score_writing_old', 'score_total_old',
        'score_reading_new', 'score_listening_new', 'score_writing_new', 'score_speaking_new', 'score_total_new',
        'target_cutoff_new', 'target_reading_new', 'target_listening_new', 'target_writing_new', 'target_speaking_new',
        'target_wish_new',
        'target_cutoff_old', 'target_reading_old', 'target_listening_old', 'target_speaking_old', 'target_writing_old'
    ];

    numberFields.forEach(field => {
        const input = form.querySelector(`[name="${field}"]`);
        if (input && app[field] !== null && app[field] !== undefined) {
            input.value = app[field];
        }
    });

    // 목표 점수의 체크박스 3개는 저장된 값에서 되살린다 (탭 전환보다 먼저)
    restoreTargetChecks(app);
    applicationState.appliedAt = app.created_at || null;   // 날짜 검사의 기준일(신청한 날)

    // textarea 필드
    const textareaFields = ['writing_sample_1', 'writing_sample_2'];
    textareaFields.forEach(field => {
        const textarea = form.querySelector(`textarea[name="${field}"]`);
        if (textarea && app[field]) {
            textarea.value = app[field];
        }
    });

    // 라디오 버튼
    if (app.has_toefl_score) {
        const radio = form.querySelector(`input[name="has_toefl_score"][value="${app.has_toefl_score}"]`);
        if (radio) {
            radio.checked = true;
            radio.dispatchEvent(new Event('change'));
        }
    }

    // 호주/뉴질랜드 직접 제출 라디오
    if (app.is_au_nz_direct_submit) {
        const radio = form.querySelector(`input[name="is_au_nz_direct_submit"][value="${app.is_au_nz_direct_submit}"]`);
        if (radio) {
            radio.checked = true;
        }
    }

    // 지인 추천 라디오
    if (app.referral_from_friend) {
        const radio = form.querySelector(`input[name="referral_from_friend"][value="${app.referral_from_friend}"]`);
        if (radio) {
            radio.checked = true;
            radio.dispatchEvent(new Event('change'));
        }
    }

    // 체크박스
    if (app.privacy_agreement) {
        const cb = form.querySelector('input[name="privacy_agreement"]');
        if (cb) cb.checked = true;
    }

    // 환불 계좌 — 은행 선택 복원 (없으면 구버전 bank_account 문자열에서 최선 파싱)
    restoreBankSelection(app);

    // 선택 필드 (select)
    const selectFields = ['daily_study_time', 'toefl_reason'];
    selectFields.forEach(field => {
        const select = form.querySelector(`select[name="${field}"]`);
        if (select && app[field]) {
            select.value = app[field];
        }
    });

    // 점수 버전 탭 전환
    // DB에 score_version이 null/잘못된 경우: 실제 데이터로 판단
    let actualScoreVersion = app.score_version;
    
    if (!actualScoreVersion || actualScoreVersion === 'new') {
        // null이거나 new인데 실제 old 데이터만 있으면 → old
        if (!app.score_total_new && app.score_total_old) {
            actualScoreVersion = 'old';
        }
    }
    if (!actualScoreVersion || actualScoreVersion === 'old') {
        // null이거나 old인데 실제 new 데이터만 있으면 → new
        if (!app.score_total_old && app.score_total_new) {
            actualScoreVersion = 'new';
        }
    }
    // 그래도 null이면 기본값 old (HTML 기본 활성 탭)
    if (!actualScoreVersion) actualScoreVersion = 'old';
    
    const scoreTabName = actualScoreVersion === 'old' ? 'old-score' : 'new-score';
    const scoreTab = document.querySelector(`[data-tab="${scoreTabName}"]`);
    if (scoreTab) scoreTab.click();

    // 목표 점수 버전 탭 전환
    // DB에 target_version이 null/잘못된 경우: 실제 데이터로 판단
    let actualTargetVersion = app.target_version;
    
    if (!actualTargetVersion || actualTargetVersion === 'new') {
        if (!app.target_cutoff_new && app.target_cutoff_old) {
            actualTargetVersion = 'old';
        }
    }
    if (!actualTargetVersion || actualTargetVersion === 'old') {
        if (!app.target_cutoff_old && app.target_cutoff_new) {
            actualTargetVersion = 'new';
        }
    }
    // 그래도 null이면: 데이터가 있는 쪽, 둘다 없으면 기본 new (HTML 기본 활성 탭)
    if (!actualTargetVersion) {
        actualTargetVersion = app.target_cutoff_old ? 'old' : 'new';
    }
    
    const targetTabName = actualTargetVersion === 'old' ? 'old-target' : 'new-target';
    const targetTab = document.querySelector(`[data-tab="${targetTabName}"]`);
    if (targetTab) targetTab.click();

    // 🔒 안전장치: 비활성 탭의 모든 required를 강제 해제
    // (DB에 target_version이 잘못 저장된 경우 대비)
    setTimeout(() => {
        // 현재 토플 점수 - 비활성 탭
        const oldScoreSection = document.getElementById('oldScoreSection');
        const newScoreSection = document.getElementById('newScoreSection');
        if (oldScoreSection && !oldScoreSection.classList.contains('active')) {
            oldScoreSection.querySelectorAll('input').forEach(i => i.required = false);
        }
        if (newScoreSection && !newScoreSection.classList.contains('active')) {
            newScoreSection.querySelectorAll('input').forEach(i => i.required = false);
        }
        
        // 목표 점수 - 비활성 탭
        const oldTargetSection = document.getElementById('oldTargetSection');
        const newTargetSection = document.getElementById('newTargetSection');
        if (oldTargetSection && !oldTargetSection.classList.contains('active')) {
            oldTargetSection.querySelectorAll('input, select').forEach(i => i.required = false);
        }
        if (newTargetSection && !newTargetSection.classList.contains('active')) {
            newTargetSection.querySelectorAll('input, select').forEach(i => i.required = false);
        }

        // 목표 점수 · 마감 기한 화면 상태 맞추기 (탭 전환과 날짜 채우기가 끝난 뒤)
        syncTargetUI();
        syncDeadlineUI();
        // 새 규칙 이전에 낸 신청서는 열자마자 검사에 걸릴 수 있다. 그 항목은 수정 저장을 막지 않는다.
        applicationState.blockedAtLoad = { target: getTargetStatus().block, deadline: getDeadlineStatus().block };
    }, 100);

    // 날짜 필드 (submission_deadline, preferred_completion)
    // 연도 목록은 올해부터 4년이라, 지난해 날짜가 저장된 신청서는 그 해를 목록에 더해 빈칸으로 보이지 않게 한다
    const setYear = (select, y) => {
        if (!select || !y) return;
        if (!Array.from(select.options).some(o => o.value === String(y))) {
            const o = document.createElement('option');
            o.value = String(y);
            o.textContent = y + '년';
            const after = Array.from(select.options).find(x => x.value && Number(x.value) > Number(y));
            select.insertBefore(o, after || null);
        }
        select.value = String(y);
    };
    if (app.submission_deadline) {
        const parts = app.submission_deadline.split('-');
        if (parts[0]) setYear(form.querySelector('select[name="submission_deadline_year"]'), parts[0]);
        if (parts[1]) {
            const monthSelect = form.querySelector('select[name="submission_deadline_month"]');
            if (monthSelect) monthSelect.value = parts[1];
        }
        if (parts[2]) {
            const daySelect = form.querySelector('select[name="submission_deadline_day"]');
            if (daySelect) daySelect.value = parts[2];
        }
    }

    if (app.preferred_completion) {
        const parts = app.preferred_completion.split('-');
        if (parts[0]) setYear(form.querySelector('select[name="preferred_completion_year"]'), parts[0]);
        if (parts[1]) {
            const monthSelect = form.querySelector('select[name="preferred_completion_month"]');
            if (monthSelect) monthSelect.value = parts[1];
        }
        if (parts[2]) {
            const daySelect = form.querySelector('select[name="preferred_completion_day"]');
            if (daySelect) daySelect.value = parts[2];
        }
    }

    // 수업 시작 희망일
    if (app.preferred_start_date) {
        const startDateInput = form.querySelector('input[name="preferred_start_date"]');
        if (startDateInput) startDateInput.value = app.preferred_start_date;
    }
}

function captureFormFingerprint() {
    return JSON.stringify(Array.from(new FormData(document.getElementById('applicationForm')).entries()));
}

function setupTermsModal() {
    const modal = document.getElementById('termsModal');
    const link = document.getElementById('termsPolicyLink');
    const close = document.getElementById('closeTermsModal');
    link.addEventListener('click', function(event) {
        event.preventDefault();
        modal.style.display = 'block';
    });
    close.addEventListener('click', function() {
        modal.style.display = 'none';
    });
    window.addEventListener('click', function(event) {
        if (event.target === modal) modal.style.display = 'none';
    });
}

async function loadTermsContent() {
    const content = document.getElementById('termsContent');
    try {
        const rows = await supabaseAPI.query('site_settings', {
            setting_key: 'eq.default',
            select: 'terms_content',
            limit: '1'
        });
        content.textContent = rows?.[0]?.terms_content
            ? rows[0].terms_content.replace(/\r\n/g, '\n')
            : '이용약관을 불러올 수 없습니다. 문의: messijessi@naver.com';
    } catch (error) {
        console.warn('이용약관 불러오기 실패:', error);
        content.textContent = '이용약관을 불러올 수 없습니다. 문의: messijessi@naver.com';
    }
}

function captureSignupSnapshot() {
    return {
        name: document.getElementById('applicantName').value.trim(),
        nickname: document.getElementById('accountNickname').value.trim(),
        email: document.getElementById('applicantEmail').value.trim(),
        phone: document.getElementById('applicantPhone').value.trim(),
        password: document.getElementById('accountPassword').value,
        introBookTrack: selectedIntroBookTrack(),
        marketingConsent: Boolean(document.getElementById('agreeMarketing')?.checked)
    };
}

async function validateSignupAccount(formFingerprint) {
    if (!applicationState.isAnonymous || isEditMode) return true;
    if (!emailVerify || !emailVerify.requireVerified()) {
        alert('이메일 인증을 먼저 완료해 주세요.');
        return false;
    }

    const nicknameInput = document.getElementById('accountNickname');
    const emailInput = document.getElementById('applicantEmail');
    const phoneInput = document.getElementById('applicantPhone');
    const passwordInput = document.getElementById('accountPassword');
    const passwordConfirmInput = document.getElementById('accountPasswordConfirm');
    const snapshot = captureSignupSnapshot();
    const passwordConfirm = passwordConfirmInput.value;
    const { nickname, email, phone } = snapshot;

    if (nickname.length < 2 || nickname.length > 12 || /[^가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z0-9]/.test(nickname)) {
        alert('닉네임은 한글·영문·숫자로 2~12자 입력해주세요.');
        nicknameInput.focus();
        return false;
    }
    if (snapshot.password.length < 6) {
        alert('비밀번호를 6자 이상 입력해주세요.');
        passwordInput.focus();
        return false;
    }
    if (!passwordConfirm) {
        alert('비밀번호 확인을 입력해주세요.');
        passwordConfirmInput.focus();
        return false;
    }
    if (snapshot.password !== passwordConfirm) {
        alert('비밀번호 확인이 일치하지 않아요.');
        passwordConfirmInput.focus();
        return false;
    }

    try {
        // 화면에 표시된 과거 조회 결과를 믿지 않고 현재 값으로 다시 확인한다.
        const [nicknameRows, emailRows, withdrawalRows] = await Promise.all([
            supabaseAPI.query('users', { nickname: `eq.${nickname}`, limit: '1' }),
            supabaseAPI.query('users', { email: `ilike.${escapeIlike(email)}`, limit: '1' }),
            supabaseAPI.query('withdrawal_records', {
                or: `(email.ilike.${email},phone.eq.${phone})`,
                identity_purge_after: `gt.${new Date().toISOString()}`,
                limit: '1'
            })
        ]);

        applicationState.checkedNickname = nickname;
        applicationState.nicknameAvailable = !nicknameRows || nicknameRows.length === 0;
        if (!applicationState.nicknameAvailable) {
            alert('이미 사용 중인 닉네임이에요. 다른 닉네임을 입력해주세요.');
            nicknameInput.focus();
            return false;
        }

        applicationState.checkedEmail = email;
        applicationState.emailAvailable = !emailRows || emailRows.length === 0;
        if (!applicationState.emailAvailable) {
            saveDraftNow();
            const goLogin = confirm('이미 가입된 이메일이에요. 로그인한 뒤 같은 신청서를 이어서 작성하시겠어요?');
            if (goLogin) {
                sessionStorage.setItem(APPLICATION_DRAFT_HANDOFF_KEY, '1');
                window.location.href = APPLICATION_LOGIN_REDIRECT;
            }
            else emailInput.focus();
            return false;
        }

        if (withdrawalRows && withdrawalRows.length > 0) {
            alert('탈퇴 후 30일 동안은 다시 가입할 수 없어요. 30일이 지난 뒤 다시 신청해주세요.');
            return false;
        }

        if (captureFormFingerprint() !== formFingerprint) {
            alert('확인 중 입력 내용이 바뀌었습니다. 현재 내용으로 다시 제출해주세요.');
            return false;
        }
        const currentPasswordConfirm = passwordConfirmInput.value;
        if (currentPasswordConfirm !== passwordConfirm || currentPasswordConfirm !== snapshot.password) {
            updateAccountPasswordConfirmation();
            alert('확인 중 비밀번호 확인 값이 바뀌었습니다. 현재 내용으로 다시 제출해주세요.');
            passwordConfirmInput.focus();
            return false;
        }
    } catch (error) {
        console.error('가입 가능 여부 최종 확인 실패:', error);
        alert('가입 가능 여부를 확인하지 못했습니다. 잠시 후 다시 시도해주세요.');
        return false;
    }

    return snapshot;
}

function sessionFromUser(user) {
    return {
        id: user.id,
        name: user.name,
        nickname: user.nickname || '',
        email: user.email,
        phone: user.phone,
        level: user.level || 2,
        role: user.role || 'user'
    };
}

function saveUserSession(user) {
    const session = sessionFromUser(user);
    localStorage.setItem('iontoefl_user', JSON.stringify(session));
    localStorage.setItem('iontoefl_login_time', Date.now().toString());
    applicationState.user = session;
    applicationState.isAnonymous = false;
    migrateDraftToUser(session);
    setupAccountFields(session, false);
    return session;
}

function selectedIntroBookTrack() {
    const selected = document.querySelector('input[name="is_au_nz_direct_submit"]:checked');
    return selected && selected.value === 'yes' ? 'australia' : 'regular';
}

async function createOrRecoverAccount(snapshot) {
    const { email, password } = snapshot;
    const payload = {
        name: snapshot.name,
        nickname: snapshot.nickname,
        email,
        phone: snapshot.phone,
        password,
        level: 2,
        blocked: false,
        role: 'user',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul',
        intro_book_track: snapshot.introBookTrack,
        marketing_consent: snapshot.marketingConsent,
        marketing_consent_at: snapshot.marketingConsent ? new Date().toISOString() : null
    };

    try {
        const created = await supabaseAPI.post('users', payload);
        if (!created) throw new Error('계정 생성 결과가 없습니다.');
        return saveUserSession(created);
    } catch (error) {
        // 서버 저장 뒤 응답만 유실됐을 수 있다. 같은 이메일과 비밀번호의 방금 만든 계정만 복구한다.
        try {
            const rows = await supabaseAPI.query('users', { email: `ilike.${escapeIlike(email)}`, limit: '1' });
            const recovered = rows && rows[0];
            if (recovered && recovered.password === password && recovered.nickname === payload.nickname) {
                return saveUserSession(recovered);
            }
        } catch (recoveryError) {
            console.warn('계정 생성 응답 유실 복구 실패:', recoveryError);
        }
        throw error;
    }
}

async function saveApplicationIdempotently(formData, user) {
    const existing = await supabaseAPI.getById('applications', formData.id);
    if (existing) {
        assertRecoveredApplicationOwner(existing, user);
        return { application: existing, shouldSendSideEffects: false };
    }

    try {
        const created = await supabaseAPI.post('applications', formData);
        return { application: created, shouldSendSideEffects: true };
    } catch (error) {
        // 같은 UUID의 동시 제출 또는 저장 성공 뒤 응답 유실이면 기존 행을 이어 쓴다.
        const recovered = await supabaseAPI.getById('applications', formData.id);
        if (!recovered) throw error;
        assertRecoveredApplicationOwner(recovered, user);
        // 이 실행은 아직 후속을 보내기 전이므로 응답 유실 복구 뒤 한 번 이어서 보낸다.
        return { application: recovered, shouldSendSideEffects: true };
    }
}

async function findExistingChallengeApplication(user) {
    const commonFilters = {
        deleted: 'neq.true',
        withdrawn_at: 'is.null',
        order: 'created_at.desc',
        limit: '100'
    };
    let rows = [];

    if (user.id) {
        rows = await supabaseAPI.query('applications', {
            user_id: `eq.${user.id}`,
            ...commonFilters
        });
    }

    let existing = (rows || []).find(application => application.application_type !== 'book_only');
    if (existing || !user.email) return existing || null;

    // user_id가 없던 과거 신청은 기존 화면과 같은 이메일 기준으로 한 번 더 찾는다.
    rows = await supabaseAPI.query('applications', {
        email: `eq.${user.email}`,
        ...commonFilters
    });
    existing = (rows || []).find(application => application.application_type !== 'book_only');
    return existing || null;
}

async function withApplicationSubmissionLock(lockKey, callback) {
    if (navigator.locks && typeof navigator.locks.request === 'function') {
        return navigator.locks.request(`iontoefl-application-${lockKey}`, callback);
    }
    return callback();
}

function assertRecoveredApplicationOwner(application, user) {
    const sameUserId = application.user_id && user.id && application.user_id === user.id;
    const sameEmail = String(application.email || '').toLowerCase() === String(user.email || '').toLowerCase();
    const sameOwner = application.user_id ? sameUserId : sameEmail;
    if (!sameOwner || application.application_type !== 'challenge') {
        throw new Error('기존 신청서의 소유자를 확인할 수 없습니다.');
    }
}

// Setup form submission
function setupFormSubmission() {
    const form = document.getElementById('applicationForm');
    
    form.addEventListener('submit', async function(e) {
        e.preventDefault();

        // 긴 신청서 전체를 먼저 검증한다. 계정은 이 검증이 끝난 뒤에만 만든다.
        if (!validateForm()) {
            return;
        }

        const submitBtn = form.querySelector('button[type="submit"]');
        const originalBtnText = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 확인 중...';

        const formFingerprint = captureFormFingerprint();
        const signupValidation = await validateSignupAccount(formFingerprint);
        if (!signupValidation) {
            submitBtn.innerHTML = originalBtnText;
            submitBtn.disabled = false;
            return;
        }

        // 마지막 입력까지 즉시 보존한 뒤 계정/신청 저장을 시작한다.
        if (!isEditMode) saveDraftNow();

        // 신청 데이터에는 계정 전용 값과 동의 전용 값을 넣지 않는다.
        const formData = collectFormData();

        // Show loading state
        submitBtn.innerHTML = isEditMode 
            ? '<i class="fas fa-spinner fa-spin"></i> 수정 중...'
            : '<i class="fas fa-spinner fa-spin"></i> 제출 중...';
        submitBtn.disabled = true;

        try {
            let result;
            
            if (isEditMode && editApplicationId) {
                // 수정 모드: PATCH로 업데이트
                formData.updated_date = new Date().toISOString();
                result = await supabaseAPI.patch('applications', editApplicationId, formData);
                
                if (!result) {
                    throw new Error('신청서 수정에 실패했습니다.');
                }
                
                // 수정 완료 모달 표시
                showEditSuccessModal();
            } else {
                let sessionUser = applicationState.user;
                if (!sessionUser) {
                    sessionUser = await createOrRecoverAccount(signupValidation);
                }

                if (!sessionUser || !sessionUser.id || !sessionUser.email) {
                    throw new Error('신청 계정을 확인할 수 없습니다.');
                }

                formData.id = getStableApplicationId();
                formData.user_id = sessionUser.id;
                formData.user_email = sessionUser.email;
                formData.name = sessionUser.name || formData.name;
                formData.phone = sessionUser.phone || formData.phone;
                formData.email = sessionUser.email;
                formData.application_type = 'challenge';
                formData.book_access_enabled = true;
                if (applicationState.restartOf) {
                    // 재시작(수강 2): 수강 번호·원 신청서·교재 체크를 함께 저장. n8n 웹훅은 formData를 통째로 보내므로 enrollment_no가 같이 간다(→ 일반 판정·재시작 문단).
                    // 학생 유형은 넣지 않는다: 다시 신청 여부는 isRestartApp(enrollment_no)로 판정하고, 유형은 관리자가 정한다(2026-11-26).
                    formData.enrollment_no = 2;
                    formData.restart_of = applicationState.restartOf.id;
                    formData.restart_materials = Array.isArray(applicationState.restartOf.restart_materials) ? applicationState.restartOf.restart_materials : [];
                }

                let existingDifferentApplication = null;
                await withApplicationSubmissionLock(`user-${sessionUser.id}`, async () => {
                    const existingChallenge = await findExistingChallengeApplication(sessionUser);
                    // 재시작: 가장 최근 챌린지 신청서가 바로 그 수강 1이면 통과. (다른 탭에서 이미 수강 2가 생겼으면 그게 최근이라 막힌다)
                    const restartOk = !!(applicationState.restartOf && existingChallenge && existingChallenge.id === applicationState.restartOf.id);
                    if (existingChallenge && existingChallenge.id !== formData.id && !restartOk) {
                        existingDifferentApplication = existingChallenge;
                        return;
                    }

                    const saved = await saveApplicationIdempotently(formData, sessionUser);
                    result = saved.application;

                    // 재시작: 수강 1 신청서에 "수강 2 번호"를 적어 카드·허용을 끝낸다(1회 한정)
                    if (result && applicationState.restartOf && saved.shouldSendSideEffects) {
                        try {
                            await supabaseAPI.patch('applications', applicationState.restartOf.id, { superseded_by: result.id });
                        } catch (e) { console.warn('[restart] 수강 1 superseded_by 기록 실패:', e); }
                    }

                    if (!result) {
                        throw new Error('신청서 제출에 실패했습니다.');
                    }

                    // 새 저장 또는 현재 POST의 응답 유실 복구에서만 후속을 한 번 실행한다.
                    if (saved.shouldSendSideEffects) {
                        try {
                            await sendTelegramNotification(formData);
                        } catch (notifyErr) {
                            console.warn('텔레그램 알림 발송 실패:', notifyErr);
                        }

                        const appId = Array.isArray(result) ? result[0]?.id : result?.id;
                        if (appId) {
                            fetch(N8N_WEBHOOK_URL, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ ...formData, app_id: appId })
                            }).catch(webhookErr => {
                                console.warn('n8n 웹훅 호출 실패:', webhookErr);
                            });
                        }
                    }
                });

                if (existingDifferentApplication) {
                    clearApplicationDraft();
                    alert('이미 내벨업챌린지 신청서를 제출하셨습니다. 내 신청 현황으로 이동합니다.');
                    window.location.href = `application-detail.html?id=${existingDifferentApplication.id}`;
                    return;
                }

                clearApplicationDraft();

                // Show success modal
                showSuccessModal();
            }

        } catch (error) {
            console.error('Error submitting application:', error);
            if (isEditMode) {
                alert('신청서 수정 중 오류가 발생했습니다. 다시 시도해주세요.');
            } else if (applicationState.user) {
                alert('계정은 확인되었습니다. 작성 내용도 보존되어 있으니 신청서 제출만 다시 시도해주세요.');
            } else {
                alert('신청서 제출 중 오류가 발생했습니다. 작성 내용은 보존되어 있습니다. 다시 시도해주세요.');
            }
            submitBtn.innerHTML = originalBtnText;
            submitBtn.disabled = false;
        }
    });
}

// Validate form
function validateForm() {
    const agreeTerms = document.getElementById('agreeTerms');
    const agreePrivacy = document.getElementById('agreePrivacy');
    if (agreeTerms && !agreeTerms.checked) {
        alert('이용약관에 동의해주세요.');
        agreeTerms.focus();
        return false;
    }
    if (agreePrivacy && !agreePrivacy.checked) {
        alert('개인정보 수집 및 이용에 동의해주세요.');
        agreePrivacy.focus();
        return false;
    }

    // 환불 계좌 정보 검증
    const bankNameInput = document.getElementById('bankNameInput');
    const acctNumInput = document.getElementById('accountNumberInput');
    const acctHolderInput = document.getElementById('accountHolderInput');
    if (bankNameInput && !bankNameInput.value) {
        alert('환불 계좌의 은행명을 선택해주세요.');
        const trigger = document.getElementById('bankTrigger');
        if (trigger) trigger.focus();
        return false;
    }
    if (acctNumInput && !acctNumInput.value.trim()) {
        alert('환불 계좌번호를 입력해주세요.');
        acctNumInput.focus();
        return false;
    }
    if (acctNumInput && /[^0-9]/.test(acctNumInput.value)) {
        alert('계좌번호는 ‘-’(하이픈) 없이 숫자만 입력해주세요.');
        acctNumInput.focus();
        return false;
    }
    if (acctHolderInput && !acctHolderInput.value.trim()) {
        alert('환불 계좌의 예금주명을 입력해주세요.');
        acctHolderInput.focus();
        return false;
    }

    // Check if writing samples are required and valid (when no TOEFL score)
    const hasToeflScore = document.querySelector('input[name="has_toefl_score"]:checked');
    
    if (hasToeflScore && hasToeflScore.value === 'no') {
        const writingSample1 = document.querySelector('textarea[name="writing_sample_1"]').value.trim();
        const writingSample2 = document.querySelector('textarea[name="writing_sample_2"]').value.trim();

        if (writingSample1) {
            const sentences1 = writingSample1.split(/[.!?]+/).filter(s => s.trim().length > 0);
            if (sentences1.length < 5) {
                alert('영어 실력 평가 Question 1: 최소 5문장 이상 작성해주세요.');
                document.querySelector('textarea[name="writing_sample_1"]').focus();
                return false;
            }
        }

        if (writingSample2) {
            const sentences2 = writingSample2.split(/[.!?]+/).filter(s => s.trim().length > 0);
            if (sentences2.length < 5) {
                alert('영어 실력 평가 Question 2: 최소 5문장 이상 작성해주세요.');
                document.querySelector('textarea[name="writing_sample_2"]').focus();
                return false;
            }
        }
    }

    // Validate TOEFL scores if provided (old version)
    if (hasToeflScore && hasToeflScore.value === 'yes') {
        // 총점: 개정전 또는 개정후 중 하나는 입력해야 함
        const scoreTotalOld = document.querySelector('input[name="score_total_old"]');
        const scoreTotalNew = document.querySelector('input[name="score_total_new"]');
        const hasOldScore = scoreTotalOld && scoreTotalOld.value.trim() !== '';
        const hasNewScore = scoreTotalNew && scoreTotalNew.value.trim() !== '';
        
        if (!hasOldScore && !hasNewScore) {
            alert('현재 토플 점수의 Overall Score를 개정전 또는 개정후 중 하나는 입력해주세요.');
            return false;
        }

        const scoreVersion = document.querySelector('input[name="score_version"]:checked');
        
        if (scoreVersion && scoreVersion.value === 'old') {
            const scores = ['reading_old', 'listening_old', 'speaking_old', 'writing_old'];
            for (const section of scores) {
                const input = document.querySelector(`input[name="score_${section}"]`);
                if (input && input.value) {
                    const score = parseInt(input.value);
                    if (isNaN(score) || score < 0 || score > 30) {
                        alert(`${section.replace('_old', '').toUpperCase()} 점수는 0-30 사이여야 합니다.`);
                        return false;
                    }
                }
            }
        }
        
        // Validate new version scores
        if (scoreVersion && scoreVersion.value === 'new') {
            const scores = ['reading_new', 'listening_new', 'speaking_new', 'writing_new'];
            for (const section of scores) {
                const input = document.querySelector(`input[name="score_${section}"]`);
                if (input && input.value) {
                    const score = parseFloat(input.value);
                    if (isNaN(score) || score < 1 || score > 6 || (score % 0.5 !== 0)) {
                        alert(`${section.replace('_new', '').toUpperCase()} 점수는 1-6 사이의 0.5 단위여야 합니다.`);
                        return false;
                    }
                }
            }
        }
    }

    // 목표 점수 · 마감 기한: 화면에 보이는 안내와 같은 판정으로 막는다
    const blockedAtLoad = applicationState.blockedAtLoad || {};
    for (const [key, status] of [['target', getTargetStatus()], ['deadline', getDeadlineStatus()]]) {
        if (!status.block) continue;
        if (blockedAtLoad[key]) continue;   // 옛 신청서: 열 때 이미 이 상태였다
        alert(status.alert);
        if (status.focus) status.focus.focus();
        return false;
    }

    // 호주/뉴질랜드 직접 제출 여부 필수 체크
    const auNzRadio = document.querySelector('input[name="is_au_nz_direct_submit"]:checked');
    if (!auNzRadio) {
        alert('호주/뉴질랜드 기관 직접 제출 여부를 선택해주세요.');
        const firstAuNzRadio = document.querySelector('input[name="is_au_nz_direct_submit"]');
        if (firstAuNzRadio) firstAuNzRadio.focus();
        return false;
    }

    // 이온토플을 알게 된 경로: 최소 하나는 입력해야 함 (재시작 신청서는 이 섹션을 숨기므로 검사하지 않음)
    if (applicationState.restartForm) return true;
    const referralSearchKeyword = (document.querySelector('input[name="referral_search_keyword"]')?.value || '').trim();
    const referralSocialMedia = (document.querySelector('select[name="referral_social_media"]')?.value || '').trim();
    const referralFromFriend = document.querySelector('input[name="referral_from_friend"]:checked')?.value;
    const referralFriendName = (document.querySelector('input[name="referral_friend_name"]')?.value || '').trim();
    const referralOther = (document.querySelector('textarea[name="referral_other"]')?.value || '').trim();

    const hasSearchKeyword = referralSearchKeyword !== '';
    const hasSocialMedia = referralSocialMedia !== '';
    const hasFriendReferral = referralFromFriend === 'yes' && referralFriendName !== '';
    const hasOther = referralOther !== '';

    if (!hasSearchKeyword && !hasSocialMedia && !hasFriendReferral && !hasOther) {
        // 지인 추천 "예"인데 추천인 성함이 비어있는 경우 안내 분기
        if (referralFromFriend === 'yes' && referralFriendName === '') {
            alert('지인 추천을 "예"로 선택하셨다면 추천인 성함을 입력해주세요.');
            const friendNameInput = document.querySelector('input[name="referral_friend_name"]');
            if (friendNameInput) friendNameInput.focus();
            return false;
        }
        alert('이온토플을 알게 된 경로를 최소 하나 이상 입력해주세요.');
        const searchKeywordInput = document.querySelector('input[name="referral_search_keyword"]');
        if (searchKeywordInput) searchKeywordInput.focus();
        return false;
    }

    return true;
}

// Collect form data
function collectFormData() {
    const form = document.getElementById('applicationForm');
    const formData = new FormData(form);
    const data = {};

    // ※ 주인(user_id/user_email)은 여기서 넣지 않는다.
    //    신청서를 '새로 만들 때'(아래 POST 분기)에만 로그인 계정으로 한 번 정하고,
    //    '수정'(PATCH)에서는 손대지 않아 주인이 바뀌지 않게 한다. (관리자가 학생 신청서를
    //    수정 저장할 때 주인이 admin-account로 덮이던 버그 방지 — 2026-09-04)

    // Collect all form fields
    for (let [key, value] of formData.entries()) {
        if (APPLICATION_SIGNUP_FIELDS.has(key)) {
            continue;
        }
        if (key.startsWith('ui_')) {
            continue;   // 화면 전용 체크박스 (DB 칸이 아니다)
        }
        if (key === 'score_history' || key === 'target_note' || key === 'score_version' || key === 'target_version') {
            // 점수/목표 관련 텍스트 필드는 score_/target_ prefix지만 숫자가 아님 → 문자열 그대로
            // (score_version/target_version은 'old'/'new' 문자열이므로 parseFloat 하면 NaN→null 됨)
            data[key] = value;
        } else if (key.startsWith('score_') || key.startsWith('target_')) {
            // Convert score fields to numbers
            data[key] = value ? parseFloat(value) : null;
        } else if (key === 'no_target_score' || key === 'privacy_agreement' || key === 'confirm_kakao') {
            // Convert checkboxes to boolean
            data[key] = value === 'on';
        } else {
            data[key] = value;
        }
    }
    
    // Merge submission deadline date parts
    if (data.submission_deadline_year && data.submission_deadline_month) {
        data.submission_deadline = data.submission_deadline_year + '-' + data.submission_deadline_month;
        if (data.submission_deadline_day) {
            data.submission_deadline += '-' + data.submission_deadline_day;
        }
    }
    delete data.submission_deadline_year;
    delete data.submission_deadline_month;
    delete data.submission_deadline_day;
    
    // Merge preferred completion date parts (optional)
    if (data.preferred_completion_year && data.preferred_completion_month) {
        data.preferred_completion = data.preferred_completion_year + '-' + data.preferred_completion_month;
        if (data.preferred_completion_day) {
            data.preferred_completion += '-' + data.preferred_completion_day;
        }
    } else {
        data.preferred_completion = null;   // 수정 저장에서 지운 희망 시점이 DB에 남지 않게
    }
    delete data.preferred_completion_year;
    delete data.preferred_completion_month;
    delete data.preferred_completion_day;

    // Use directly entered total score
    // score_version이 비어있어도 실제 입력된 점수로 판단해서 total_score를 채운다
    if (data.has_toefl_score === 'yes') {
        if (!data.score_version) {
            // 버전 표시가 비어있으면 입력된 점수 쪽으로 자동 보정
            if (data.score_total_old || data.score_reading_old) {
                data.score_version = 'old';
            } else if (data.score_total_new || data.score_reading_new) {
                data.score_version = 'new';
            }
        }
        if (data.score_total_old) {
            data.total_score = data.score_total_old;
        } else if (data.score_total_new) {
            data.total_score = data.score_total_new;
        }
    }

    // 호주/뉴질랜드 직접 제출 여부
    const auNzRadio = document.querySelector('input[name="is_au_nz_direct_submit"]:checked');
    data.is_au_nz_direct_submit = auNzRadio ? auNzRadio.value : null;

    // 토플 점수 "없음" 선택 시 score_history는 사용자에게 보이지 않으므로 null로 초기화
    if (data.has_toefl_score === 'no') {
        data.score_history = null;
    }

    // 목표 칸 정리 — 전부 값 또는 빈 값으로 명시한다.
    // (수정 저장은 보낸 칸만 바꾼다. 잠긴 칸·숨긴 칸이 전송에서 빠지면 옛값이 남으므로 여기서 한 번에 채운다)
    const T_NEW = ['target_cutoff_new', 'target_reading_new', 'target_listening_new', 'target_writing_new', 'target_speaking_new'];
    const T_OLD = ['target_cutoff_old', 'target_reading_old', 'target_listening_old', 'target_speaking_old', 'target_writing_old'];
    const blankTargets = (keys) => keys.forEach(k => { data[k] = null; });
    [...T_NEW, ...T_OLD, 'target_wish_new'].forEach(k => { if (data[k] === undefined || Number.isNaN(data[k])) data[k] = null; });

    // 한 탭만 남긴다: 활성 탭 기준. 활성 탭이 비어 있고 다른 탭에만 값이 있으면 그쪽으로 보정한다.
    const tgState = readTargetInput();
    const hasOldCutoff = data.target_cutoff_old !== null;
    const newHasTarget = data.target_cutoff_new !== null || tgState.noCut || data.target_wish_new !== null;
    let keepVersion = data.target_version === 'old' ? 'old' : 'new';
    if (keepVersion === 'new' && !newHasTarget && hasOldCutoff) keepVersion = 'old';
    if (keepVersion === 'old' && !hasOldCutoff && newHasTarget) keepVersion = 'new';
    data.target_version = keepVersion;

    if (keepVersion === 'old') {
        blankTargets(T_NEW);
        data.target_wish_new = null;
        data.no_target_score = false;                       // '커트라인 없음'은 일반 탭에서만 인정
    } else {
        blankTargets(T_OLD);
        data.no_target_score = tgState.noCut;
        if (tgState.noCut) blankTargets(T_NEW);              // 커트라인과 영역별만 비운다 (추가 설명은 그대로)
        else if (!tgState.secOn) blankTargets(T_NEW.slice(1));
        if (tgState.same) data.target_wish_new = null;       // '커트라인만 넘으면 돼요'
    }
    // 희망 점수를 비우면 마이페이지에서 넣은 영역별 희망도 같이 비운다 (수정 저장일 때만. 새 신청은 원래 비어 있다)
    if (isEditMode && data.target_wish_new === null) {
        TG_SECTIONS.forEach(s => { data['target_wish_' + s] = null; });
    }

    // 환불 계좌: 분리된 3개 필드를 합친 문자열도 저장 (관리자 표시·구버전 호환)
    if (data.bank_name || data.account_number || data.account_holder) {
        data.bank_account = [data.bank_name, data.account_number, data.account_holder]
            .map(v => (v || '').trim())
            .filter(Boolean)
            .join(' ');
    }

    // Set status
    data.status = '접수완료';
    data.current_step = 1;
    data.program = data.preferred_program;
    data.submitted_date = new Date().toISOString();

    return data;
}

// Show success modal (새 신청서 제출)
function showSuccessModal() {
    const modal = document.getElementById('successModal');
    modal.style.display = 'block';

    // Close modal when clicking outside
    window.addEventListener('click', function(e) {
        if (e.target === modal) {
            window.location.href = 'application.html';
        }
    });
}

// Show edit success modal (수정 완료)
function showEditSuccessModal() {
    const modal = document.getElementById('successModal');
    // 모달 내용 변경
    const modalContent = modal.querySelector('.success-modal');
    if (modalContent) {
        modalContent.innerHTML = `
            <div class="success-icon">
                <i class="fas fa-check-circle"></i>
            </div>
            <h2>신청서가 수정되었습니다!</h2>
            <p>신청서가 성공적으로 수정되었습니다.<br>변경된 내용이 반영되었습니다.</p>
            <button class="btn-primary" onclick="window.location.href='application.html'">
                <i class="fas fa-list"></i> 신청 내역 확인
            </button>
        `;
    }
    modal.style.display = 'block';

    window.addEventListener('click', function(e) {
        if (e.target === modal) {
            window.location.href = 'application.html';
        }
    });
}

// Auto-save form data to localStorage
function getAnonymousDraftKey(createIfMissing = true) {
    let token = sessionStorage.getItem(APPLICATION_DRAFT_SESSION_KEY);
    if (!token && createIfMissing) {
        token = crypto.randomUUID();
        sessionStorage.setItem(APPLICATION_DRAFT_SESSION_KEY, token);
    }
    return token ? `iontoefl_form_draft_anon_${token}` : null;
}

function getUserDraftKey(user = applicationState.user) {
    if (!user || !user.id) return null;
    return `iontoefl_form_draft_user_${user.id}`;
}

function migrateLegacyUserDraft(userKey, user = applicationState.user) {
    if (!userKey || !user?.email) return;

    const legacyKey = `iontoefl_form_draft_${user.email}`;
    const legacyDraft = localStorage.getItem(legacyKey);
    if (!legacyDraft) return;

    // 새 소유자 초안이 없을 때만 옛 이메일 초안을 한 번 옮긴다.
    if (localStorage.getItem(userKey) === null) {
        try {
            const parsedDraft = JSON.parse(legacyDraft);
            APPLICATION_DRAFT_EXCLUDED_FIELDS.forEach(field => delete parsedDraft[field]);
            localStorage.setItem(userKey, JSON.stringify(parsedDraft));
        } catch (error) {
            console.warn('기존 신청서 초안 이관 실패:', error);
        }
    }

    // 새 초안을 덮어쓰지 않으며, 옛 키는 다시 살아나지 않도록 한 번만 처리한다.
    localStorage.removeItem(legacyKey);
}

function prepareDraftContext() {
    const anonymousKey = getAnonymousDraftKey(applicationState.isAnonymous);
    const userKey = getUserDraftKey();
    const explicitHandoff = sessionStorage.getItem(APPLICATION_DRAFT_HANDOFF_KEY) === '1';

    if (userKey && anonymousKey && explicitHandoff) {
        const anonymousDraft = localStorage.getItem(anonymousKey);
        if (anonymousDraft) {
            // 사용자가 명시적으로 '로그인하고 이어쓰기'를 골랐으므로 지금 작성본이 우선이다.
            localStorage.setItem(userKey, anonymousDraft);
            localStorage.removeItem(anonymousKey);
        }
        sessionStorage.removeItem(APPLICATION_DRAFT_HANDOFF_KEY);
    }

    if (userKey) migrateLegacyUserDraft(userKey);

    applicationState.draftKey = userKey || anonymousKey;
    let draft = null;
    try {
        draft = JSON.parse(localStorage.getItem(applicationState.draftKey) || 'null');
    } catch (error) {
        localStorage.removeItem(applicationState.draftKey);
    }
    applicationState.draftApplicationId = draft?.__application_id || crypto.randomUUID();
    return draft;
}

function getStableApplicationId() {
    if (!applicationState.draftApplicationId) prepareDraftContext();
    return applicationState.draftApplicationId;
}

function collectDraftData() {
    const form = document.getElementById('applicationForm');
    const data = { __application_id: getStableApplicationId() };
    for (const [key, value] of new FormData(form).entries()) {
        if (APPLICATION_DRAFT_EXCLUDED_FIELDS.has(key)) continue;
        if (applicationState.user && ['name', 'phone', 'email', 'account_nickname'].includes(key)) continue;
        data[key] = value;
    }
    return data;
}

function saveDraftNow() {
    if (isEditMode || applicationCompleted) return;
    if (!applicationState.draftKey) prepareDraftContext();
    if (!applicationState.draftKey) return;
    localStorage.setItem(applicationState.draftKey, JSON.stringify(collectDraftData()));
}

function migrateDraftToUser(user) {
    const oldKey = applicationState.draftKey || getAnonymousDraftKey(false);
    const newKey = getUserDraftKey(user);
    if (!newKey) return;
    if (oldKey && oldKey !== newKey) {
        const draft = localStorage.getItem(oldKey);
        if (draft) localStorage.setItem(newKey, draft);
        localStorage.removeItem(oldKey);
    }
    applicationState.draftKey = newKey;
}

function clearApplicationDraft() {
    applicationCompleted = true;
    clearTimeout(applicationAutoSaveTimeout);
    applicationAutoSaveTimeout = null;
    if (applicationState.draftKey) localStorage.removeItem(applicationState.draftKey);
    const anonymousKey = getAnonymousDraftKey(false);
    if (anonymousKey) localStorage.removeItem(anonymousKey);
    sessionStorage.removeItem(APPLICATION_DRAFT_SESSION_KEY);
    sessionStorage.removeItem(APPLICATION_DRAFT_HANDOFF_KEY);
    applicationState.draftKey = null;
    applicationState.draftApplicationId = null;
}

function setupAutoSave() {
    const form = document.getElementById('applicationForm');
    const savedDraft = prepareDraftContext();

    // Check for existing draft
    if (savedDraft) {
        const shouldRestore = confirm('저장된 작성 중인 신청서가 있습니다. 불러오시겠습니까?');
        if (shouldRestore) {
            restoreFormData(savedDraft);
        } else {
            localStorage.removeItem(applicationState.draftKey);
            applicationState.draftApplicationId = crypto.randomUUID();
        }
    }

    // 입력 전 새로고침에서도 동일 제출 ID가 유지되도록 메타를 먼저 기록한다.
    saveDraftNow();

    // Auto-save on input
    form.addEventListener('input', function() {
        clearTimeout(applicationAutoSaveTimeout);
        applicationAutoSaveTimeout = setTimeout(() => {
            saveDraftNow();
            
            // Show save indicator (optional)
            showSaveIndicator();
        }, 2000); // Save after 2 seconds of inactivity
    });
}

// Restore form data from object
function restoreFormData(data) {
    for (let [key, value] of Object.entries(data)) {
        if (key === '__application_id' || APPLICATION_DRAFT_EXCLUDED_FIELDS.has(key)) continue;
        if (applicationState.user && ['name', 'phone', 'email', 'account_nickname'].includes(key)) continue;
        const elements = Array.from(document.querySelectorAll(`[name="${key}"]`));
        if (elements.length === 0) continue;

        if (elements[0].type === 'radio') {
            const selected = elements.find(element => element.value === String(value));
            if (selected) {
                selected.checked = true;
                selected.dispatchEvent(new Event('change'));
            }
        } else if (elements[0].type === 'checkbox') {
            if (value === 'on' || value === true) {
                elements[0].checked = true;
                elements[0].dispatchEvent(new Event('change'));
            }
        } else {
            elements[0].value = value;
        }
    }

    // 은행명은 hidden input뿐 아니라 사용자가 보는 선택 트리거도 함께 복원한다.
    restoreBankSelection(data);

    // hidden 버전값만 바꾸면 보이는 탭과 저장 대상이 어긋나므로 기존 탭 전환을 그대로 실행한다.
    const scoreTab = data.score_version === 'new' ? 'new-score' : (data.score_version === 'old' ? 'old-score' : null);
    const targetTab = data.target_version === 'old' ? 'old-target' : (data.target_version === 'new' ? 'new-target' : null);
    if (scoreTab) document.querySelector(`[data-tab="${scoreTab}"]`)?.click();
    if (targetTab) document.querySelector(`[data-tab="${targetTab}"]`)?.click();

    syncTargetUI();
    syncDeadlineUI();
}

// Show save indicator
function showSaveIndicator() {
    // Create or update save indicator
    let indicator = document.getElementById('autoSaveIndicator');
    if (!indicator) {
        indicator = document.createElement('div');
        indicator.id = 'autoSaveIndicator';
        indicator.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            background: var(--accent-color);
            color: white;
            padding: 10px 20px;
            border-radius: 8px;
            font-size: 0.9rem;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            z-index: 9999;
            opacity: 0;
            transition: opacity 0.3s ease;
        `;
        indicator.innerHTML = '<i class="fas fa-check"></i> 자동 저장됨';
        document.body.appendChild(indicator);
    }

    // Show indicator
    indicator.style.opacity = '1';

    // Hide after 2 seconds
    setTimeout(() => {
        indicator.style.opacity = '0';
    }, 2000);
}

// AU/NZ tooltip toggle
function toggleAuNzTooltip() {
    const content = document.getElementById('auNzTooltipContent');
    if (content) {
        content.style.display = content.style.display === 'none' ? 'block' : 'none';
    }
}

// Word/sentence counter for writing samples (optional enhancement)
function setupWritingCounters() {
    const writingSample1 = document.querySelector('textarea[name="writing_sample_1"]');
    const writingSample2 = document.querySelector('textarea[name="writing_sample_2"]');

    [writingSample1, writingSample2].forEach(textarea => {
        if (!textarea) return;
        
        const counter = document.createElement('div');
        counter.style.cssText = 'font-size: 0.9rem; color: #777; margin-top: 0.5rem;';
        textarea.parentElement.appendChild(counter);

        textarea.addEventListener('input', function() {
            const text = this.value.trim();
            const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0).length;
            const words = text.split(/\s+/).filter(w => w.length > 0).length;
            
            counter.textContent = `${sentences} sentences, ${words} words`;
            
            if (sentences >= 5) {
                counter.style.color = 'var(--accent-color)';
            } else {
                counter.style.color = '#ff6b6b';
            }
        });
    });
}

// Call setup for writing counters
setTimeout(setupWritingCounters, 100);

// Setup date dropdowns
function setupDateDropdowns() {
    const currentYear = new Date().getFullYear();
    
    // Populate year dropdowns (current year + 3 years)
    const yearSelects = [
        document.querySelector('select[name="submission_deadline_year"]'),
        document.querySelector('select[name="preferred_completion_year"]')
    ];
    
    yearSelects.forEach(select => {
        if (!select) return;
        for (let i = 0; i < 4; i++) {
            const year = currentYear + i;
            const option = document.createElement('option');
            option.value = year;
            option.textContent = year + '년';
            select.appendChild(option);
        }
    });
    
    // Populate day dropdowns (1-31)
    const daySelects = [
        document.querySelector('select[name="submission_deadline_day"]'),
        document.querySelector('select[name="preferred_completion_day"]')
    ];
    
    daySelects.forEach(select => {
        if (!select) return;
        for (let day = 1; day <= 31; day++) {
            const option = document.createElement('option');
            const dayStr = String(day).padStart(2, '0');
            option.value = dayStr;
            option.textContent = day + '일';
            select.appendChild(option);
        }
    });
}

// ==================== 텔레그램 알림 (Edge Function 경유) ====================

async function sendTelegramNotification(formData) {
    await fetch(`${SUPABASE_URL}/functions/v1/telegram-notify`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
        },
        body: JSON.stringify({
            type: 'new_application',
            data: {
                name: formData.name,
                email: formData.email,
                phone: formData.phone,
                target_score: formData.target_score,
                preferred_program: formData.preferred_program,
                enrollment_no: formData.enrollment_no || 1
            }
        })
    });
}

// ================================================
// 재시작(수강 2) 작성 모드 — 2026-10-16
//   guardFormAccess()가 "허용된 수강 1"을 찾으면 applicationState.restartOf에 넣는다.
//   여기서는 안내 띠를 보여주고 주소·환불 계좌를 수강 1에서 미리 채운다(이름·연락처·이메일은 로그인 정보로 이미 잠겨 있음).
//   점수·목표·시험일·공부 시간·다짐은 학생이 새로 쓴다.
// ================================================
function applyRestartMode(prevApp) {
    try {
        applyRestartFormLayout();
        const header = document.querySelector('.form-header');
        if (header && !document.getElementById('restartFormBanner')) {
            const copy = (typeof RESTART_COPY !== 'undefined' && RESTART_COPY.formBanner)
                ? RESTART_COPY.formBanner
                : '기존 수강생 재시작 신청서예요. 점수·목표·시험 일정은 지금 기준으로 새로 적어 주세요.';
            header.insertAdjacentHTML('beforeend', `
                <div id="restartFormBanner" style="margin-top:14px; background:#efeaf7; color:#5b4a7d; border-radius:12px; padding:12px 16px; font-size:13.5px; line-height:1.7; text-align:left;">
                    <strong style="display:block; margin-bottom:2px;"><i class="fas fa-redo" style="margin-right:6px;"></i>다시 시작 신청서 (수강 2)</strong>${copy}
                </div>`);
        }
        const set = (sel, val) => { const el = document.querySelector(sel); if (el && val && !el.value) el.value = val; };
        set('input[name="address"]', prevApp.address);
        set('#accountNumberInput', prevApp.account_number);
        set('#accountHolderInput', prevApp.account_holder);
        if (prevApp.bank_name) {
            const hidden = document.getElementById('bankNameInput');
            const content = document.getElementById('bankTriggerContent');
            if (hidden && !hidden.value) hidden.value = prevApp.bank_name;
            if (content) content.innerHTML = `<span class="bank-trigger-name">${restartEsc(prevApp.bank_name)}</span>`;
        }
        // 희망 프로그램·첨삭 희망은 지난 값으로 미리 골라 두되, 바꿀 수 있다
        set('select[name="preferred_program"]', prevApp.preferred_program);
        set('select[name="preferred_correction"]', prevApp.preferred_correction);
        // 제목은 목록 표시에 쓰이니 비우지 않고 기본값(고칠 수 있음)
        set('input[name="application_title"]', (typeof RESTART_COPY !== 'undefined' && RESTART_COPY.formTitleDefault) || '재시작 신청서 (수강 2)');
        // 점수 이력: [지난 기록 불러오기] 버튼 + 최근 실제 성적으로 점수 칸 미리 채움
        setupRestartHistory(prevApp);
    } catch (e) {
        console.warn('[restart] 재시작 모드 적용 실패(무시):', e);
    }
}

/**
 * 픽스데이 진행 중 신청서 화면(대표 확정 2026-12-02).
 *   - 머리(.form-header)에 "지금은 픽스데이 기간이에요 · 승인되면 자리가 남아 있을 때 픽스데이로 등록할 수 있어요"(학생 대기 화면과 같은 FIXDAY_COPY).
 *   - 스라첨삭 칸: "필요하신가요?" + [필요해요][필요 없어요] 두 버튼 + 판단 안내 상자(시안 1). 저장 값은 그대로 신청희망/미신청
 *     (원래 select를 숨겨 두고 버튼이 그 값을 바꾼다 → 임시저장·복원·수정 모드·관리 화면 모두 그대로).
 *   - 진행 여부는 화면을 열 때 fixday_status() 한 번. 닫힘·조회 실패·재시작 신청서면 원래 화면 그대로.
 */
const FIXDAY_FORM_COPY = {
    correctionLabel: '스라첨삭 (Speaking & Writing)이 필요하신가요?',
    correctionNote: '답해주신 건 참고로만 볼게요.<br>개별분석에서 <b>목표 점수까지 꼭 필요하다</b>고 판단되면, 픽스데이로 등록하실 때 무료로 넣어드려요.<br>지금 일정에 버겁거나 없어도 된다고 보이면 넣지 않아요.'
};
let _fixdayFormUndo = null;

async function applyFixdayFormNotes() {
    if (applicationState.restartOf || applicationState.restartForm) return;
    if (typeof fetchFixdayStatus !== 'function' || typeof fixdayOpenRoundId !== 'function') return;
    const st = await fetchFixdayStatus();
    if (!fixdayOpenRoundId(st)) return;
    if (applicationState.restartOf || applicationState.restartForm) return;   // 조회하는 사이 재시작 화면이 됐으면 그대로
    const sel = document.querySelector('select[name="preferred_correction"]');
    const group = sel && sel.closest('.form-group');
    const header = document.querySelector('.form-header');
    if (!sel || !group || !header || document.getElementById('fixdayFormHint')) return;
    const L = (typeof FIXDAY_COPY !== 'undefined') ? FIXDAY_COPY : { waitingLabel: '지금은 픽스데이 기간이에요', waitingLine: '승인되면 자리가 남아 있을 때 픽스데이로 등록할 수 있어요' };

    // 1) 머리 안내 한 줄
    const hint = document.createElement('p');
    hint.id = 'fixdayFormHint';
    hint.style.cssText = 'margin:14px 0 0; text-align:center; font-size:14px; color:#5b4a7d; line-height:1.6; word-break:keep-all;';
    hint.innerHTML = '<span style="display:inline-block; width:7px; height:7px; border-radius:50%; background:#9480c5; margin-right:8px; vertical-align:2px;"></span>'
        + '<strong style="color:#4c1d95;">' + L.waitingLabel + '</strong> · ' + L.waitingLine;
    header.appendChild(hint);

    // 2) 스라첨삭 칸
    const label = group.querySelector('label');
    const smalls = Array.from(group.querySelectorAll('small'));
    const saved = { label: label ? label.innerHTML : '', smallsDisplay: smalls.map(s => s.style.display) };
    if (label) label.textContent = FIXDAY_FORM_COPY.correctionLabel;
    smalls.forEach(s => { s.style.display = 'none'; });
    sel.style.display = 'none';
    const btnRow = document.createElement('div');
    btnRow.id = 'fixdayCorrectionButtons';
    btnRow.style.cssText = 'display:flex; gap:8px;';
    const choices = [['신청희망', '필요해요'], ['미신청', '필요 없어요']];
    const buttons = choices.map(([val, text]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.value = val;
        b.textContent = text;
        b.style.cssText = 'flex:1; padding:12px 10px; border-radius:10px; font-size:14px; font-family:inherit; cursor:pointer; transition:background .15s, border-color .15s;';
        b.addEventListener('click', () => {
            sel.value = (sel.value === val) ? '' : val;   // 같은 것을 다시 누르면 선택 해제(이 칸은 필수가 아님)
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            sel.dispatchEvent(new Event('input', { bubbles: true }));   // 임시저장 트리거
        });
        btnRow.appendChild(b);
        return b;
    });
    const paint = () => buttons.forEach(b => {
        const on = sel.value === b.dataset.value;
        b.style.border = '1px solid ' + (on ? '#8b6fd0' : '#e2e8f0');
        b.style.background = on ? '#f5f1fc' : '#fff';
        b.style.color = on ? '#5b4a7d' : '#64748b';
        b.style.fontWeight = on ? '700' : '500';
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // 임시저장 복원·수정 모드는 select.value를 이벤트 없이 바꾸므로, 값이 바뀔 때마다 버튼을 다시 칠한다
    const proto = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
    Object.defineProperty(sel, 'value', { configurable: true, get() { return proto.get.call(this); }, set(v) { proto.set.call(this, v); paint(); } });
    sel.addEventListener('change', paint);
    const note = document.createElement('div');
    note.id = 'fixdayCorrectionNote';
    note.style.cssText = 'margin-top:8px; color:#5b4a7d; background:#f3eef3; border-radius:8px; padding:10px 12px; line-height:1.65; font-size:12.5px; word-break:keep-all;';
    note.innerHTML = FIXDAY_FORM_COPY.correctionNote;
    sel.insertAdjacentElement('afterend', btnRow);
    btnRow.insertAdjacentElement('afterend', note);
    paint();

    // 재시작 화면으로 바뀌면(수정 모드에서 늦게 판정) 원래대로 되돌린다
    _fixdayFormUndo = () => {
        hint.remove(); btnRow.remove(); note.remove();
        delete sel.value; sel.style.display = '';
        if (label) label.innerHTML = saved.label;
        smalls.forEach((s, i) => { s.style.display = saved.smallsDisplay[i]; });
        _fixdayFormUndo = null;
    };
}

/**
 * 재시작 신청서 화면 정리(대표 확정 2026-10-17). 새로 쓸 때와 수강 2 신청서를 고칠 때 둘 다 쓴다.
 *   - 숨김(빈칸으로 저장, 필수 해제): 머리 안내문 · 직업 · 블로그 글 · 알게 된 경로 · 노트북 준비
 *   - 보이는 섹션 번호 다시 매김
 *   - 설명 한 줄: 점수 설명 · 공부 방법 · 영어 실력 평가 · 첨삭 · 다짐 머리말
 *   저장되는 칸(DB 열)은 하나도 바뀌지 않는다. 일반 신청서는 이 함수를 타지 않는다.
 */
function applyRestartFormLayout() {
    if (applicationState.restartForm) return;
    applicationState.restartForm = true;
    if (typeof _fixdayFormUndo === 'function') _fixdayFormUndo();   // 재시작은 픽스데이 대상이 아님
    const C = (typeof RESTART_COPY !== 'undefined') ? RESTART_COPY : {};
    const esc = (typeof restartEsc === 'function') ? restartEsc : (s => String(s == null ? '' : s));
    const hideWrap = (sel, wrapSel) => {
        const el = document.querySelector(sel);
        const wrap = el && el.closest(wrapSel);
        if (!wrap) return;
        wrap.style.display = 'none';
        wrap.classList.add('restart-hidden');
        wrap.querySelectorAll('[required]').forEach(i => { i.required = false; });
    };
    // 1) 머리 안내문("승인률…")은 띠가 대신한다
    const desc = document.querySelector('.form-header .form-description');
    if (desc) desc.style.display = 'none';
    // 2) 숨김
    hideWrap('input[name="occupation"]', '.form-section');
    hideWrap('textarea[name="memorable_blog_content"]', '.form-section');
    hideWrap('input[name="referral_search_keyword"]', '.form-section');
    hideWrap('textarea[name="program_note"]', '.form-group');
    // 3) 섹션 번호 다시 매김
    let n = 0;
    document.querySelectorAll('.form-section').forEach(sec => {
        const num = sec.querySelector('.section-number');
        if (num && !sec.classList.contains('restart-hidden')) num.textContent = String(++n);
    });
    // 4) 설명 한 줄
    const note = (text) => `<small class="restart-note" style="display:block; margin-top:8px; color:#5b4a7d; background:#efeaf7; border-radius:8px; padding:8px 11px; line-height:1.6; font-size:12.5px;"><i class="fas fa-redo" style="margin-right:6px; font-size:11px;"></i>${esc(text)}</small>`;
    const after = (sel, text) => {
        const el = document.querySelector(sel);
        if (!el || !text) return;
        const g = el.closest('.form-group') || el.parentElement;
        g.insertAdjacentHTML('beforeend', note(text));
    };
    after('textarea[name="score_history"]', C.formNoteScoreHistory);
    after('textarea[name="current_study_method"]', C.formNoteStudyMethod);
    const wdesc = document.querySelector('#writingSection .section-description');
    if (wdesc && C.formNoteWriting) wdesc.insertAdjacentHTML('afterend', note(C.formNoteWriting));
    after('select[name="preferred_correction"]', C.formNoteCorrection);
    const pledge = document.querySelector('textarea[name="give_up_plan"]');
    const pledgeGroup = pledge && pledge.closest('.form-group');
    if (pledgeGroup && C.formNotePledge) pledgeGroup.insertAdjacentHTML('beforebegin', note(C.formNotePledge));
}

/**
 * 점수 이력(대표 확정 2026-10-17):
 *   - "점수 관련 상세 설명" 위에 [지난 기록 불러오기] 버튼. 누르면 지난 신청서 점수 + 테스트룸 실제 성적(날짜·점수만, 메모 제외)을 칸에 넣는다.
 *   - 테스트룸에 등록한 가장 최근 실제 성적이 있으면 점수 칸(개정 1~6)을 미리 채운다(비어 있을 때만, 고칠 수 있음).
 */
async function setupRestartHistory(prevApp) {
    const C = (typeof RESTART_COPY !== 'undefined') ? RESTART_COPY : {};
    const hist = document.querySelector('textarea[name="score_history"]');
    if (!hist) return;
    const uid = applicationState.user && (applicationState.user.id || applicationState.user.user_id);
    let actual = [];
    try {
        if (uid) {
            actual = await supabaseAPI.query('toefl_actual_scores', {
                'user_id': `eq.${uid}`,
                'select': 'test_date,reading,listening,speaking,writing,overall,legacy_total',
                'order': 'test_date.asc',
                'limit': '50'
            }) || [];
        }
    } catch (e) { console.warn('[restart] 실제 성적 조회 실패(무시):', e); actual = []; }

    // 버튼 + 한 줄 안내
    if (!document.getElementById('restartLoadHistoryBtn')) {
        const wrap = document.createElement('div');
        wrap.id = 'restartLoadHistoryWrap';
        wrap.style.cssText = 'display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:0 0 8px;';
        wrap.innerHTML = `<button type="button" id="restartLoadHistoryBtn" style="display:inline-flex; align-items:center; gap:7px; padding:8px 14px; border-radius:9px; border:1px solid #d9cde6; background:#efeaf7; color:#5b4a7d; font-weight:700; font-size:13px; cursor:pointer;"><i class="fas fa-history"></i>${restartEsc(C.formHistoryButton || '지난 기록 불러오기')}</button><span style="font-size:12px; color:#64748b; line-height:1.5;">${restartEsc(C.formHistoryHint || '')}</span>`;
        hist.parentElement.insertBefore(wrap, hist);
        wrap.querySelector('#restartLoadHistoryBtn').addEventListener('click', () => {
            const text = buildRestartHistoryText(prevApp, actual);
            const cur = hist.value.trim();
            hist.value = cur ? cur + '\n\n' + text : text;
            hist.dispatchEvent(new Event('input', { bubbles: true }));
            hist.focus();
        });
    }

    // 점수 칸 미리 채움: 가장 최근 실제 성적(개정 1~6)
    const latest = actual.length ? actual[actual.length - 1] : null;
    const yes = document.querySelector('input[name="has_toefl_score"][value="yes"]');
    const anyChecked = document.querySelector('input[name="has_toefl_score"]:checked');
    const totalNew = document.querySelector('input[name="score_total_new"]');
    if (latest && latest.overall != null && yes && !anyChecked && totalNew && !totalNew.value) {
        yes.checked = true;
        yes.dispatchEvent(new Event('change', { bubbles: true }));
        const tab = document.querySelector('[data-tab="new-score"]');
        if (tab) tab.click();
        const put = (name, v) => { const el = document.querySelector(`input[name="${name}"]`); if (el && v != null && !el.value) el.value = v; };
        put('score_reading_new', latest.reading);
        put('score_listening_new', latest.listening);
        put('score_speaking_new', latest.speaking);
        put('score_writing_new', latest.writing);
        put('score_total_new', latest.overall);
    }
}

function buildRestartHistoryText(prevApp, actual) {
    const C = (typeof RESTART_COPY !== 'undefined') ? RESTART_COPY : {};
    const v = (x) => (x == null || x === '') ? '-' : String(x);
    const v1 = (x) => (x == null || x === '' || isNaN(Number(x))) ? v(x) : Number(x).toFixed(1);   // 개정 점수(1~6)는 4.0처럼 한 자리
    const whenOf = (app) => {
        const iso = app.submitted_date ? String(app.submitted_date) : (app.created_at ? new Date(Number(app.created_at) || app.created_at).toISOString() : '');
        const m = iso.match(/^(\d{4})-(\d{2})/);
        return m ? `${m[1]}년 ${Number(m[2])}월` : '지난 수강';
    };
    const lines = [];
    const p = prevApp || {};
    const hasNew = p.score_total_new != null && p.score_total_new !== '';
    const hasOld = p.score_total_old != null && p.score_total_old !== '';
    if (p.has_toefl_score === 'no' || (!hasNew && !hasOld)) {
        lines.push(`${C.formHistoryPrev || '[지난 수강 신청 때 점수]'} ${whenOf(p)} · 점수 없이 신청(영어 글쓰기로 평가)`);
    } else if (hasNew && (p.score_version === 'new' || !hasOld)) {
        lines.push(`${C.formHistoryPrev || '[지난 수강 신청 때 점수]'} ${whenOf(p)} · 총점 ${v1(p.score_total_new)} (R ${v1(p.score_reading_new)} / L ${v1(p.score_listening_new)} / S ${v1(p.score_speaking_new)} / W ${v1(p.score_writing_new)})`);
    } else {
        lines.push(`${C.formHistoryPrev || '[지난 수강 신청 때 점수]'} ${whenOf(p)} · 총점 ${v(p.score_total_old)}점(개정 전 0~120 체계; R ${v(p.score_reading_old)} / L ${v(p.score_listening_old)} / S ${v(p.score_speaking_old)} / W ${v(p.score_writing_old)})`);
    }
    (actual || []).forEach(a => {
        const legacy = a.legacy_total ? ` (개정 전 환산 ${a.legacy_total}점)` : '';
        lines.push(`${C.formHistoryActual || '[테스트룸에 등록한 실제 시험]'} ${v(a.test_date)} · 총점 ${v1(a.overall)}${legacy} (R ${v1(a.reading)} / L ${v1(a.listening)} / S ${v1(a.speaking)} / W ${v1(a.writing)})`);
    });
    lines.push(C.formHistoryNow || '[그 뒤 본 시험이나 지금 상황] ← 여기에 적어 주세요');
    return lines.join('\n');
}
