/**
 * ================================================
 * restart-shared.js — 재시작(수강 2) 공용 (2026-10-16)
 * ================================================
 * 학생 화면(대시보드·신청 상세·개별분석 보기)과 관리자 화면(관리창·계약서 설정)이 같이 쓰는 것만 둔다.
 *   - RESTART_COPY: 재시작 카드·신청서 띠·가격 박스 문구 (대표 확정 2026-10-16)
 *   - RESTART_MATERIALS: 카드에서 체크하는 실물 교재 목록 (대표 확정 2026-10-16: 단어장 · 빈 노트테이킹)
 *   - CONTRACT_TYPES / contractTypeForApp / contractTypeLabel / latestContractOfType: 계약서 종류 5개 (nevelup · correction · restart · restart_correction · fixday)
 *   - getRestartPricingBox: 수강 2용 "이용가 및 할인 내역" 박스
 *   - 픽스데이(2026-12-01): isFixdayPriced / fetchFixdayStatus / fixdayWaitingApplies / fixdayDotsHtml
 */

// 대표 확정 문구(2026-10-16). 톤: 책망 없음, 기존 수강생 배려, '한 번 수강생은 영원한 수강생'.
const RESTART_COPY = {
    cardTitle: '한 번 수강생은 영원한 수강생이에요',
    cardBody: '갑작스러운 일정이나 사정으로 지난 수강을 끝까지 못 가셨어도 괜찮아요. 그럴 수 있어요. 그래서 기존 수강생께만, 딱 한 번 다시 시작할 기회를 열어 뒀어요. 수강료는 다시 받지 않을게요. 보증금 10만원만 새로 걸고 처음부터 같이 다시 가요.',
    cardMaterialsLabel: '실물 교재가 다시 필요하면 체크해 주세요 (없으면 그대로 두세요)',
    cardButton: '다시 시작 요청하기',
    cardRequested: '요청이 접수됐어요. 확인 후 카카오톡으로 안내드릴게요.',
    cardAllowed: '다시 시작이 열렸어요. 신청서를 새로 작성해 주세요.',
    cardAllowedButton: '신청서 작성하기',
    formBanner: '기존 수강생 재시작 신청서예요. 이름·이메일·연락처는 계정 정보라 그대로이고, 주소·환불 계좌는 지난 신청서 값이 미리 채워져 있어요(바뀌었으면 고쳐 주세요). 점수·목표·시험 일정·공부 시간·다짐은 지금 기준으로 새로 적어 주세요.',
    priceTitle: '기존 수강생 재시작 안내',
    priceIntro: '수강료(100만원)는 다시 받지 않아요. 한 번 수강생은 영원한 수강생이니까요. 보증금만 새로 걸고, 과정은 처음부터 다시 시작해요.',
    priceTuitionLabel: '수강료',
    priceExamLabel: '시험료 지원',
    priceExamNote: '시험료 지원 21만원도 그대로 드려요. 대신 조건도 새로 시작돼요 — 이번 수강 안에 실제 시험 2회 접수, 점수 인증, 후기 1회.',
    priceDepositNote: '지난 보증금은 환급 조건에 못 미쳐 소멸됐어요. 이번 보증금은 과제 인증률대로 다시 돌려드려요: 95% 이상 전액, 90% 이상 9만원, 80% 이상 8만원, 70% 이상 7만원, 70% 미만 0원.',
    priceCorrectionNew: '지난번에 첨삭 없이 하셨다면, 이번엔 라이팅·스피킹을 같이 잡는 걸 권해요.',
    priceCorrectionAgain: '지난 수강의 첨삭은 처음부터 다시 받아요(추가 비용 없음).',
    priceFinalNote: '추가 금액은 없고, 위 금액만 입금하시면 돼요.',
    // 재시작 신청서 화면(대표 확정 2026-10-17): 숨김·설명·불러오기
    formTitleDefault: '재시작 신청서 (수강 2)',
    formNoteScoreHistory: '지난 수강이 끝난 뒤에 본 시험이 있으면 그 시험 기준으로 적어 주세요. 없으면 가장 최근 시험이에요.',
    formNoteStudyMethod: '지난 수강이 끝난 뒤부터 지금까지 어떻게 공부했는지(안 했으면 \'쉬었음\'도 괜찮아요) 적어 주세요.',
    formNoteWriting: '지난번에 쓰셨더라도 지금 실력을 다시 보려는 거예요. 검색이나 수정 없이, 지금 바로 떠오르는 대로 써 주세요.',
    formNoteCorrection: '지난 수강에 첨삭이 없었다면 새로 신청(+200,000원), 있었다면 처음부터 다시 받는 데 추가 비용이 없어요. 최종 안내는 개별분석에서 드려요.',
    formNotePledge: '지난번에 끝까지 가지 못한 이유를 떠올려 보고 적어 주세요. 이번 계획을 짤 때 그대로 반영돼요.',
    formHistoryButton: '지난 기록 불러오기',
    formHistoryHint: '지난 신청서의 점수와 테스트룸에 등록한 실제 시험 성적을 아래 칸에 넣어 드려요. 그 뒤 상황만 덧붙여 주세요.',
    formHistoryPrev: '[지난 수강 신청 때 점수]',
    formHistoryActual: '[테스트룸에 등록한 실제 시험]',
    formHistoryNow: '[그 뒤 본 시험이나 지금 상황] ← 여기에 적어 주세요: 언제, 얼마나 준비해서, 어디가 어려웠는지'
};

// 대표 확정(2026-10-16): 다시 요청할 수 있는 실물 교재 2개
const RESTART_MATERIALS = ['단어장', '빈 노트테이킹'];

/** HTML 이스케이프 — 페이지마다 escapeHtml이 있을 수도 없을 수도 있어 여기서 하나 둔다 */
function restartEsc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[m]));
}

function isRestartApp(app) {
    return !!app && Number(app.enrollment_no) >= 2;
}

/**
 * 수강 2 신청서가 삭제될 때(학생 상세·학생 목록·관리자 일괄 삭제) 수강 1에 붙은 "수강 2로 이어졌다" 표시를 지운다.
 * 안 지우면 카드도 안 뜨고 신청서도 못 써서 학생이 갇힌다(2026-10-17 대표 범위 추가).
 * 삭제가 성공한 뒤에 부른다. 실패해도 삭제 흐름은 막지 않는다.
 */
async function releaseRestartLink(deletedApp) {
    try {
        if (!deletedApp || !deletedApp.restart_of || typeof supabaseAPI === 'undefined') return false;
        await supabaseAPI.patch('applications', deletedApp.restart_of, { superseded_by: null });
        console.log('[restart] 수강 1 superseded_by 해제:', deletedApp.restart_of);
        return true;
    } catch (e) {
        console.warn('[restart] 수강 1 superseded_by 해제 실패(무시):', e);
        return false;
    }
}

/**
 * 계약서 종류 표(2026-12-01): 이름·미리보기 샘플 금액을 한 곳에. 선택칸·이름표·변경 창·미리보기 샘플이 이것을 읽는다.
 *   sample: 계약서 미리보기의 예시 입금 금액(실제 계약 금액이 아님)
 */
const CONTRACT_TYPES = [
    { type: 'nevelup',            label: '내벨업챌린지', option: '내벨업챌린지 (기본)',    sample: '890,000',   correction: false },
    { type: 'correction',         label: '첨삭포함',     option: '첨삭포함',               sample: '1,090,000', correction: true },
    { type: 'restart',            label: '재시작',       option: '재시작 (수강 2)',        sample: '100,000',   correction: false },
    { type: 'restart_correction', label: '재시작+첨삭',  option: '재시작 + 첨삭 (수강 2)', sample: '300,000',   correction: true },
    { type: 'fixday',             label: '픽스데이',     option: '픽스데이',               sample: '790,000',   correction: true }
];

function contractTypeInfo(type) {
    return CONTRACT_TYPES.find(t => t.type === type) || CONTRACT_TYPES[0];
}

/** 신청서 → 자동 발송·추천할 계약서 종류 */
function contractTypeForApp(app) {
    if (!app) return 'nevelup';
    if (isRestartApp(app)) return app.correction_enabled ? 'restart_correction' : 'restart';
    if (isFixdayPriced(app)) return 'fixday';
    return app.correction_enabled ? 'correction' : 'nevelup';
}

function contractTypeLabel(type) {
    return contractTypeInfo(type).label;
}

/** 활성 계약서 목록 + 종류 → 그 종류의 가장 최근 계약서 1개(없으면 null). 학생 동의 자동 발송·관리 창 추천이 같이 쓴다(E17). */
function latestContractOfType(contracts, type) {
    let best = null;
    (contracts || []).forEach(c => {
        if ((c.contract_type || 'nevelup') !== type) return;
        if (!best || Number(c.created_at) > Number(best.created_at)) best = c;
    });
    return best;
}

/** 수강 2 신청서용 가격 박스 — application-detail.js getPricingBox()와 같은 모양 */
function getRestartPricingBox(app, showPaymentNoticeArg) {
    const esc = restartEsc;
    const row = (label, value, valueColor = '#1e293b', strong = false) => `
        <div style="display: flex; justify-content: space-between; gap: 12px; padding: 8px 0;">
            <span class="pb-label" style="color: #64748b; font-size: 13px;">${label}</span>
            <span class="pb-value" style="font-weight: ${strong ? 700 : 600}; color: ${valueColor}; font-size: 13px; text-align: right;">${value}</span>
        </div>`;
    const note = (text) => `
        <div style="padding: 0 0 8px 0;">
            <p class="pb-note" style="font-size: 10px; color: #94a3b8; line-height: 1.5; margin: 0;">${text}</p>
        </div>`;
    const corrFee = Number(app.correction_fee) || 0;
    const corrMode = app.correction_mode || (app.correction_enabled ? 'new' : 'none');
    const finalPrice = Number(app.final_price) || (100000 + corrFee);
    const showPaymentNotice = (showPaymentNoticeArg === undefined) ? !app.deposit_confirmed_by_admin : !!showPaymentNoticeArg;
    return `
        <style>
            @media (min-width: 768px) {
                .pb-title { font-size: 15px !important; }
                .pb-label { font-size: 14px !important; }
                .pb-value { font-size: 14px !important; }
                .pb-note { font-size: 11px !important; }
                .pb-final-label { font-size: 15px !important; }
                .pb-final-value { font-size: 22px !important; }
                .pb-info { font-size: 13px !important; }
            }
        </style>
        <div style="background:#ffffff; border-radius:16px; padding:24px 28px; box-shadow:0 2px 20px rgba(25,28,29,0.05); margin-bottom:14px;">
            <div style="font-size:15px; font-weight:700; color:#1e293b; letter-spacing:-0.01em; margin:0 0 6px 0; display:flex; align-items:center; gap:8px;"><i class="fas fa-receipt" style="font-size:13px; color:#9c8ea0;"></i> ${esc(RESTART_COPY.priceTitle)}</div>
            <p style="font-size:13px; color:#5b4a7d; line-height:1.7; margin:0 0 14px 0;">${esc(RESTART_COPY.priceIntro)}</p>

            ${row(esc(RESTART_COPY.priceTuitionLabel || '수강료'), '0원', '#2f855a')}
            ${row(esc(RESTART_COPY.priceExamLabel || '시험료 지원'), '-', '#2f855a')}
            ${note(esc(RESTART_COPY.priceExamNote))}
            ${app.correction_enabled ? row('스라첨삭 (Speaking &amp; Writing)', corrFee > 0 ? `+${corrFee.toLocaleString()}원` : '0원', '#5b4a7d') : ''}
            ${app.correction_enabled ? note(esc(corrMode === 'again' ? RESTART_COPY.priceCorrectionAgain : RESTART_COPY.priceCorrectionNew)) : ''}
            ${row('보증금 (환불)', '+100,000원', '#5b4a7d')}
            ${note(esc(RESTART_COPY.priceDepositNote))}

            <div style="display: flex; justify-content: space-between; gap: 12px; align-items: center; padding: 16px 18px; margin-top: 10px; background: #f3eef3; border-radius: 12px;">
                <span class="pb-final-label" style="color: #1e293b; font-size: 14px; font-weight: 700;">최종 입금금액</span>
                <span class="pb-final-value" style="font-weight: 700; color: #5b4a7d; font-size: 19px; letter-spacing: -0.02em;">${finalPrice.toLocaleString()}원</span>
            </div>
            <div style="padding: 14px 16px; background: #f6f8fa; border-radius: 10px; margin-top: 12px;">
                <p class="pb-info" style="font-size: 11px; color: #475569; line-height: 1.7; margin: 0;">
                    ✓ <strong>${esc(RESTART_COPY.priceFinalNote)}</strong>${showPaymentNotice ? '<br>✓ <strong>결제는 최종적으로 프로그램 및 가격, 계약서까지 동의 후 가장 마지막에 진행됩니다.</strong>' : ''}
                </p>
            </div>
        </div>
    `;
}

/* ================================================
 * 개별분석 학생 유형·동의 기한 (개별분석 프로모션 분기, 2026-11-26)
 * ================================================
 * 학생 화면·목록·대시보드·관리자 창이 같은 규칙으로 계산하도록 한 곳에 둔다.
 * DB 쪽 같은 규칙: public.analysis_agree_effective_hours(a) / public.analysis_agree_deadline(a)
 *   - is_incentive_applicant: 대표가 확정한 학생 유형만 담는다. true=무료 분석, false=수강 희망, 빈 값=미정
 *   - analysis_agree_window_hours: 동의 기간(24/72/120). 비어 있으면 옛 규칙(true면 120, 아니면 24)
 *   - analysis_deadline_override: 기한 다시 열기(항상 24시간)
 */

/** 학생 유형: 'free'(무료 분석) | 'enroll'(수강 희망) | null(미정). 확정값 → 다시 신청 → n8n 추천 순. */
function studentType(app) {
    if (!app) return null;
    if (app.is_incentive_applicant === true) return 'free';
    if (app.is_incentive_applicant === false) return 'enroll';
    if (isRestartApp(app)) return 'enroll';
    if (app.auto_analysis_type === 'promotion') return 'free';
    return null;
}

/** 저장된 동의 기간(시간). 없으면 옛 규칙. SQL과 같게 원 칸(=== true)을 본다. */
function agreeBaseHours(app) {
    const h = Number(app && app.analysis_agree_window_hours);
    if (h === 24 || h === 72 || h === 120) return h;
    return (app && app.is_incentive_applicant === true) ? 120 : 24;
}

function _agreeOverrideMs(app) {
    if (!app || !app.analysis_deadline_override) return NaN;
    return new Date(app.analysis_deadline_override).getTime();
}

/** 지금 실제로 적용되는 기간(시간): 기한을 다시 열었으면 24, 아니면 저장 기간. */
function agreeWindowHours(app) {
    return isNaN(_agreeOverrideMs(app)) ? agreeBaseHours(app) : 24;
}

/** 동의 마감(절대 ms). 다시 열기 시각 우선, 없으면 기준 시각 + 기간. 기준 시각이 없으면 NaN. */
function agreeDeadline(app) {
    const o = _agreeOverrideMs(app);
    if (!isNaN(o)) return o;
    const raw = app && (app.analysis_first_saved_at || app.analysis_saved_at);
    if (!raw) return NaN;
    const base = (typeof raw === 'number' || /^\d+$/.test(String(raw))) ? Number(raw) : new Date(raw).getTime();
    return isNaN(base) ? NaN : base + agreeBaseHours(app) * 60 * 60 * 1000;
}

/** 기간 표기: 24시간 / 3일 / 5일 (대표 확정 ⑫⑬) */
function agreeWindowLabel(hours) {
    const h = Number(hours);
    if (h === 72) return '3일';
    if (h === 120) return '5일';
    if (h > 24 && h % 24 === 0) return (h / 24) + '일';
    return h + '시간';
}

/** 학생 화면의 무료 분석 흐름: 확정 유형 무료 분석 + 결과 승인 + 저장 기간 있음(배포 뒤 새로 보낸 학생, K16). 공개된 칸만 본다. */
function isFreeAnalysisFlow(app) {
    if (!app || app.is_incentive_applicant !== true || app.analysis_status !== '승인' || !app.analysis_content) return false;
    const h = Number(app.analysis_agree_window_hours);
    return h === 24 || h === 72 || h === 120;
}

/* ================================================
 * 픽스데이 (픽스데이 가격 분기, 2026-12-01)
 * ================================================
 * 1년에 한 번 정해진 자리 수만큼 내벨업챌린지를 픽스데이 가격(수강료 690,000 · 스라첨삭 무료)으로 받는 기간.
 *   - 회차·열림·찬 수는 DB 함수 fixday_status() 하나가 계산한다(메인·학생 화면·관리 화면이 모두 이것을 쓴다).
 *   - 신청서가 픽스데이 가격인지는 isFixdayPriced(app) 하나로 판단한다(가격 박스·계약서 종류·자리 카드·관리 창).
 */

/** 저장된 가격 구조가 픽스데이인지: 재시작 아님 + 회차 번호 있음 + 첨삭 0원(무료로 저장됨). 첨삭을 끈 픽스데이도 0원이라 포함된다. */
function isFixdayPriced(app) {
    if (!app || isRestartApp(app)) return false;
    if (app.fixday_round_id === null || app.fixday_round_id === undefined || app.fixday_round_id === '') return false;
    return (Number(app.correction_fee) || 0) === 0;
}

/** 공개 조회. 실패하면 null(= 닫힘으로 처리) — 픽스데이 조회 때문에 다른 화면이 깨지지 않게. */
async function fetchFixdayStatus() {
    try {
        if (typeof supabaseAPI === 'undefined' || !supabaseAPI.rpc) return null;
        const st = await supabaseAPI.rpc('fixday_status', {});
        return (st && typeof st === 'object') ? st : null;
    } catch (e) {
        console.warn('[fixday] 상태 조회 실패(닫힘으로 처리):', e);
        return null;
    }
}

/** 열려 있는 회차 id(닫혀 있으면 null) */
function fixdayOpenRoundId(st) {
    return (st && st.open && st.current) ? st.current.id : null;
}

/**
 * 개별분석을 기다리는 학생에게 "지금은 픽스데이 기간" 안내를 보일지(K13·K28·K31).
 * 관리 창에서 이 학생의 새 분석이 픽스데이 스위치 켜짐으로 열리는 조건과 같다: 열림 + 재시작 아님 + 분석 없음 + 예약 초안 없음.
 */
function fixdayWaitingApplies(app, st) {
    if (!app || !fixdayOpenRoundId(st) || isRestartApp(app)) return false;
    const hasAnalysis = !!(app.analysis_status && app.analysis_content);
    const hasPendingDraft = !!(app.analysis_status_pending && app.analysis_content_pending);
    return !hasAnalysis && !hasPendingDraft;
}

const FIXDAY_COPY = {
    waitingLabel: '지금은 픽스데이 기간이에요',
    waitingLine: '승인되면 자리가 남아 있을 때 픽스데이로 등록할 수 있어요'
};

/** 자리 점 표시: 찬 자리 진한 점, 남은 자리 연한 점. 정원을 넘으면 "+N"(K18). */
function fixdayDotsHtml(filled, seats, size) {
    const n = Math.max(0, Number(filled) || 0), s = Math.max(1, Number(seats) || 10), d = size || 9;
    let html = '';
    for (let i = 0; i < s; i++) {
        html += `<span style="display:inline-block; width:${d}px; height:${d}px; border-radius:50%; background:${i < n ? '#7c68a8' : '#e9e2f2'}; margin-right:${Math.round(d * 0.45)}px;"></span>`;
    }
    if (n > s) html += `<span style="font-size:${d + 2}px; font-weight:700; color:#7c68a8; margin-left:2px;">+${n - s}</span>`;
    return `<span style="display:inline-flex; align-items:center; flex-wrap:wrap;">${html}</span>`;
}

/** 'YYYY-MM-DD' 또는 시각 → "12월 1일(화)" (한국 시각) */
function fixdayDateLabel(v) {
    if (!v) return '';
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(v + 'T00:00:00+09:00') : new Date(v);
    if (isNaN(d.getTime())) return '';
    const k = new Date(d.getTime() + 9 * 60 * 60 * 1000);
    return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일(${'일월화수목금토'[k.getUTCDay()]})`;
}

/** 관리 화면 [종료하기] 확인창(사이트 설정·신청서 관리 공용). 확인하면 onConfirm() */
function fixdayConfirmClose(onConfirm) {
    const old = document.getElementById('fixdayCloseDialog');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'fixdayCloseDialog';
    wrap.style.cssText = 'position:fixed; inset:0; background:rgba(15,23,42,0.35); z-index:100000; display:flex; align-items:center; justify-content:center;';
    wrap.innerHTML = `
        <div role="dialog" aria-modal="true" style="background:#fff; border-radius:14px; padding:22px 22px 18px; width:300px; max-width:90vw; box-shadow:0 20px 50px rgba(15,23,42,0.25); font-family:inherit;">
            <div style="font-size:15px; font-weight:700; color:#1e293b; margin-bottom:8px;">픽스데이를 종료할까요?</div>
            <div style="font-size:12.5px; color:#64748b; line-height:1.7; margin-bottom:16px;">메인·대기 화면·승인 화면의 픽스데이 표시가 문구 없이 사라져요. 이미 픽스데이 가격을 안내받은 학생은 그대로 진행돼요.</div>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
                <button type="button" data-act="cancel" style="padding:8px 14px; border:none; border-radius:8px; background:#f1f5f9; color:#334155; font-weight:600; cursor:pointer; font-family:inherit;">취소</button>
                <button type="button" data-act="ok" style="padding:8px 14px; border:none; border-radius:8px; background:#a53b22; color:#fff; font-weight:700; cursor:pointer; font-family:inherit;">종료하기</button>
            </div>
        </div>`;
    wrap.addEventListener('click', (e) => {
        const act = e.target.getAttribute && e.target.getAttribute('data-act');
        if (e.target === wrap || act === 'cancel') wrap.remove();
        else if (act === 'ok') { wrap.remove(); onConfirm(); }
    });
    document.body.appendChild(wrap);
}

/** 관리 화면에서 회차를 종료(누른 사람 기록). 성공하면 새 상태, 실패하면 null(알림) */
async function fixdayCloseRound(roundId) {
    try {
        const u = JSON.parse(localStorage.getItem('iontoefl_user') || 'null');
        return await supabaseAPI.rpc('fixday_close', { p_round_id: roundId, p_by: (u && (u.email || u.name)) || null });
    } catch (e) {
        alert('❌ 종료하지 못했어요.\n\n' + (e.message || ''));
        return null;
    }
}
