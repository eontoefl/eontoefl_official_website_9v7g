// ==================== 관리자 관리 모달 ====================
// sendKakaoAlimTalk()는 supabase-config.js에서 공통 유틸로 정의됨

let currentManageApp = null;

// ===== 학생 유형·동의 기한 (개별분석 프로모션 분기, 2026-11-26) =====
// 개별분석 탭 맨 위 0번 질문 "이 학생은 어떻게 신청했나요?"(무료 분석 / 수강 희망)와 동의 기한(24·72·120시간)을 관리자가 고른다.
//  - 학생 유형(is_incentive_applicant): 5만 원 할인 · 첫 도착 알림톡 · 학생 화면(무료 분석 흐름)을 정한다. 미정이면 아래 칸을 잠그고 저장을 막는다.
//  - 동의 기한(analysis_agree_window_hours): 무료 분석만 고른다. 수강 희망은 24시간 고정. 다시 신청한 학생은 수강 희망 고정.
//  - 기한 계산·표기 규칙은 restart-shared.js(agreeBaseHours/agreeWindowHours/agreeDeadline/agreeWindowLabel) 한 곳.
//  - 보낸 뒤 유형이나 기간을 바꾸면(또는 승인→조건부→다시 승인) 저장 순간부터 기한을 새로 시작한다(_agreeClockAction '다시').
const PROMO_DISCOUNT = 50000;
const PROMO_DISCOUNT_REASON = '금액 조정';
const AGREE_WINDOW_CHOICES = [24, 72, 120];
// { hasAnalysis, published, savedType, savedWindow, freeWindowDefault, lockReason, restart, auto }
let _promoToggleCtx = null;

// ===== 픽스데이 가격 (픽스데이 가격 분기, 2026-12-01) =====
// 4번 가격 칸 맨 위 스위치. 켜면 수강료 690,000(= 정가 1,000,000 − 시험료지원 210,000 − 추가 할인 100,000) · 스라첨삭 0원(무료).
//  - 가격은 _modalPriceParts() 한 곳에서 계산하고 화면 미리보기와 저장이 같이 쓴다(화면 금액 = 저장 금액).
//  - 픽스데이면 할인·사유는 칸이 아니라 상태로 정한다(칸은 표시만, 수정 모드가 readonly를 풀어도 금액이 안 바뀜, E1).
//  - 저장 때 fixday_round_id: 켜져 있으면 저장된 회차(없으면 열린 회차, E3), 꺼져 있으면 null. 동의·기한 지남으로 잠긴 학생은 키를 뺀다(E4).
const FIXDAY_DISCOUNT = 100000;
const FIXDAY_DISCOUNT_REASON = '픽스데이';
let _fixdayStatus = null;   // fetchFixdayStatus() 결과(모달 열 때)
let _fixdayNames = [];      // 열린 회차의 입금 확인 학생 이름(찬 수와 같은 집합, 삭제 표시 포함)
// { visible, on, roundId, lockReason, prev } — loadModalAnalysisTab이 만든다
let _fixdayCtx = null;

// 화면·저장 공용 가격 계산(재시작 / 픽스데이 / 일반)
function _modalPriceParts() {
    const restart = typeof isRestartApp === 'function' && isRestartApp(currentManageApp);
    const fixday = !restart && !!(_fixdayCtx && _fixdayCtx.visible && _fixdayCtx.on);
    const correctionEnabled = document.getElementById('correction_enabled')?.value === 'true';
    // 재시작(수강 2): 첨삭 '새로'만 +20만, '다시'는 0원. 수강료·추가할인 없음 → 10만 또는 30만
    const correctionMode = document.getElementById('correction_mode')?.value === 'again' ? 'again' : 'new';
    const correctionFee = !correctionEnabled ? 0 : ((fixday || (restart && correctionMode === 'again')) ? 0 : 200000);
    const basePrice = restart ? 0 : 1000000;
    const examSupport = restart ? 0 : 210000;
    const additionalDiscount = restart ? 0 : (fixday ? FIXDAY_DISCOUNT : (parseInt(document.getElementById('additional_discount')?.value) || 0));
    const discountReason = fixday ? FIXDAY_DISCOUNT_REASON : (document.querySelector('[name="discount_reason"]')?.value || '');
    const deposit = 100000;
    return {
        restart, fixday, correctionEnabled, correctionMode, correctionFee, basePrice, examSupport,
        additionalDiscount, discountReason, deposit,
        finalPrice: basePrice - examSupport + correctionFee - additionalDiscount + deposit,
        correctionLabel: fixday ? '0원 (픽스데이 무료)' : (correctionFee > 0 ? '+200,000원' : '0원 (다시)')
    };
}

// 픽스데이 스위치 켜기·끄기. 켜면 스라첨삭도 켜진다(K32, 끄는 것은 자유). 끄면 켜기 전 할인 칸 값으로 돌아간다.
function _setFixday(on) {
    const ctx = _fixdayCtx;
    if (!ctx || !ctx.visible || !!ctx.on === !!on || _fixdaySwitchBlocked()) return;
    const d = document.getElementById('additional_discount');
    const r = document.querySelector('[name="discount_reason"]');
    if (on) {
        ctx.prev = { amount: d ? d.value : 0, reason: r ? r.value : '' };
        ctx.on = true;
        if (document.getElementById('correction_enabled')?.value !== 'true') toggleOptionSwitch('correction_enabled');
    } else {
        if (d) d.value = ctx.prev ? ctx.prev.amount : 0;
        if (r) r.value = ctx.prev ? ctx.prev.reason : '';
        ctx.prev = null;
        ctx.on = false;
        _applyPriceState();
        // 끈 뒤에는 학생 유형 규칙(무료 분석 5만 원)을 다시 적용 — 0번을 고를 때와 같은 함수
        _syncPromoDiscount();
        return;
    }
    _applyPriceState();
}

// 스위치 모양·눌림 여부·안내 글·할인 칸 잠금을 한 번에 맞추고 가격을 다시 계산한다.
// 부르는 곳: 처음 그릴 때, 스위치, 결과 변경(setRejectionUIState 끝), 수정 모드(editAnalysis 끝).
// 스위치를 지금 바꿀 수 없는지: 보낸 분석(수정 모드 전) · 동의·기한 지남 잠금 · 거부/조건부승인. 모양(_applyPriceState)과 동작(_setFixday)이 같이 쓴다.
function _fixdaySwitchBlocked() {
    const ctx = _fixdayCtx || {};
    const readOnlyNow = !!(_promoToggleCtx && _promoToggleCtx.hasAnalysis) && !_analysisEditing;
    const status = _currentAnalysisStatus();
    return readOnlyNow || !!ctx.lockReason || status === '거부' || status === '조건부승인';
}

function _applyPriceState() {
    const ctx = _fixdayCtx || {};
    const bar = document.getElementById('fixdayPriceBar');
    if (bar && ctx.visible) {
        const off = _fixdaySwitchBlocked();
        const sw = document.getElementById('fixdaySwitch');
        if (sw) {
            sw.style.pointerEvents = off ? 'none' : 'auto';
            sw.style.opacity = off ? '0.6' : '1';
            sw.setAttribute('aria-checked', ctx.on ? 'true' : 'false');
        }
        const track = document.getElementById('fixday_track');
        const knob = document.getElementById('fixday_knob');
        if (track) track.style.background = ctx.on ? '#7c68a8' : '#cbd5e1';
        if (knob) knob.style.left = ctx.on ? '23px' : '3px';
        const stateText = document.getElementById('fixdayStateText');
        if (stateText) stateText.textContent = ctx.on ? '켜짐' : '꺼짐';
        const note = document.getElementById('fixdayNote');
        if (note) {
            note.textContent = ctx.lockReason
                ? ctx.lockReason
                : (ctx.on ? '수강료 690,000원 · 스라첨삭 무료 · 추가 할인 칸 잠김' : '켜면 수강료 690,000원 · 스라첨삭 무료');
        }
        const d = document.getElementById('additional_discount');
        const r = document.querySelector('[name="discount_reason"]');
        [d, r].forEach(el => {
            if (!el) return;
            el.readOnly = !!ctx.on;
            el.style.opacity = ctx.on ? '0.6' : '';
        });
        if (ctx.on) {
            if (d) d.value = FIXDAY_DISCOUNT;
            if (r) r.value = FIXDAY_DISCOUNT_REASON;
        }
    }
    if (document.getElementById('displayFinalPrice')) calculateModalPrice();
}

// 가격 칸 스위치 + 올해 등록 N/10·이름(K15). 열린 회차가 없으면 오른쪽 칸은 없다.
function _fixdayPriceBarHtml(ctx) {
    if (!ctx || !ctx.visible) return '';
    const st = _fixdayStatus;
    const openCur = (st && st.open && st.current) ? st.current : null;
    const names = (_fixdayNames || []).map(n => escapeHtml(n.name || '-') + (n.deleted ? ' <span style="color:#a53b22;">(삭제)</span>' : '')).join(' · ');
    const seats = openCur ? `
        <div style="flex:0 1 240px; background:#f6f3fa; border-radius:12px; padding:12px 14px; text-align:right;">
            <div style="font-size:11.5px; color:#7c6a99;">올해 픽스데이 등록 <span style="color:#94a3b8;">(입금 확인 기준)</span></div>
            <div style="font-size:20px; font-weight:700; color:#4c1d95; margin:2px 0 4px; font-variant-numeric:tabular-nums;">${openCur.filled} / ${openCur.seats}</div>
            <div style="font-size:11.5px; color:#64748b; line-height:1.6;">${names || '아직 없음'}</div>
        </div>` : '';
    return `
        <div id="fixdayPriceBar" style="display:flex; gap:14px; align-items:center; justify-content:space-between; flex-wrap:wrap; padding-bottom:14px; margin-bottom:6px; border-bottom:1px solid #f1f5f9;">
            <div style="flex:1 1 220px;">
                <div style="display:flex; align-items:center; gap:10px;">
                    <span style="font-weight:700; font-size:14px; color:#1e293b;">픽스데이 가격</span>
                    <span id="fixdaySwitch" role="switch" aria-checked="false" onclick="_setFixday(!(_fixdayCtx && _fixdayCtx.on))" style="position:relative; display:inline-block; width:44px; height:24px; cursor:pointer; flex-shrink:0;">
                        <span id="fixday_track" style="position:absolute; inset:0; border-radius:24px; background:#cbd5e1; transition:0.3s;"></span>
                        <span id="fixday_knob" style="position:absolute; top:3px; left:3px; width:18px; height:18px; border-radius:50%; background:#fff; transition:0.3s; box-shadow:0 1px 3px rgba(0,0,0,0.2);"></span>
                    </span>
                    <span id="fixdayStateText" style="font-size:12px; color:#64748b;">꺼짐</span>
                </div>
                <div id="fixdayNote" style="font-size:12px; color:#64748b; margin-top:6px;"></div>
            </div>
            ${seats}
        </div>`;
}

function _formatKstShort(ms) {
    return new Date(ms).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
}

// 학생 유형·기한을 잠가야 하는 이유(없으면 null). 보낸 분석에만 해당(K9).
//  - 동의 완료: 계약 단계라 유형 차이가 없음
//  - 기한 지남(승인·미동의): 유형 변경이 '다시 열기' 경로가 되지 않게 먼저 기존 방법으로 기한을 다시 열도록
function _incentiveLockReason(app, hasAnalysis) {
    if (!hasAnalysis) return null;
    if (app.student_agreed_at) return '동의한 학생은 바꿀 수 없어요';
    if (app.analysis_status === '승인') {
        const dl = agreeDeadline(app);
        if (!isNaN(dl) && dl <= Date.now()) return '기한이 지난 학생이에요. 먼저 기한을 다시 열어 주세요';
    }
    return null;
}

function _currentAnalysisStatus() {
    return document.querySelector('#statusOptionsContainer input[name="analysis_status"]:checked')?.value || '';
}

// 화면의 학생 유형: 'free' | 'enroll' | null. 다시 신청은 수강 희망, 잠겼으면 저장된 값(화면 값이 아님).
function _formStudentType() {
    const ctx = _promoToggleCtx || {};
    if (ctx.restart) return 'enroll';
    if (ctx.lockReason) return ctx.savedType;
    return document.querySelector('#typeOptionsContainer input[name="student_type"]:checked')?.value || null;
}

// 화면의 동의 기간(시간). 수강 희망은 24 고정, 잠겼으면 저장된 값. 무료 분석인데 아직 안 골랐으면 null.
function _formAgreeWindow() {
    const ctx = _promoToggleCtx || {};
    if (ctx.lockReason) return ctx.savedWindow;
    const type = _formStudentType();
    if (type !== 'free') return type ? 24 : null;
    const v = document.querySelector('#windowOptionsContainer input[name="agree_window"]:checked')?.value;
    return v ? Number(v) : null;
}

// 이번 저장의 '합친 행' = DB 공개 행(currentManageApp) + 이번 폼 값(유형·기간·결과). 예약 대기 값은 폼에 이미 채워져 있다.
function _mergedAnalysisApp() {
    const type = _formStudentType();
    return Object.assign({}, currentManageApp || {}, {
        is_incentive_applicant: type === 'free' ? true : (type === 'enroll' ? false : null),
        analysis_agree_window_hours: _formAgreeWindow(),
        analysis_status: _currentAnalysisStatus()
    });
}

// 기한 시계 판단(구현안 2-2). before = DB 공개 행, merged = 이번에 저장될 값. 이번 결과가 승인일 때만 판단한다.
//  'first' 승인 공개 이력(analysis_first_saved_at)이 없음
//  'again' 이력이 있고 학생 유형 · 저장 기간 · 지금 상태(승인 아님) 중 하나라도 바뀜
//  'none'  그 밖
function _agreeClockAction(merged, before) {
    if (!merged || merged.analysis_status !== '승인') return 'none';
    if (!before || !before.analysis_first_saved_at) return 'first';
    if ((merged.is_incentive_applicant === true) !== (before.is_incentive_applicant === true)) return 'again';
    if (agreeBaseHours(merged) !== agreeBaseHours(before)) return 'again';
    if (before.analysis_status !== '승인') return 'again';
    return 'none';
}

function _currentClockAction() {
    return _agreeClockAction(_mergedAnalysisApp(), currentManageApp);
}

// 처음·다시 공통: 기준 시각을 지금으로 옮기고, 다시 열기 시각과 두 마감 알림 발송 기록을 비운다.
function _restartAgreeClock(updateData, nowMs) {
    updateData.analysis_first_saved_at = nowMs;
    updateData.analysis_deadline_override = null;
    updateData.analysis_agree_reminder_sent_at = null;
    updateData.incentive_warning_sent_at = null;
}

// 아직 고르지 않은 것(A3). 무료 분석의 동의 기한은 결과가 조건부승인·거부면 필요 없다.
function _missingTypeWindow() {
    if (!document.getElementById('typeOptionsBox')) return [];
    // 잠긴 학생(동의 완료·기한 지남)은 유형·기한을 바꾸지 않으므로 고를 것도 없다(저장값이 비어 있어도 막지 않음)
    if (_promoToggleCtx && _promoToggleCtx.lockReason) return [];
    const type = _formStudentType();
    if (!type) return ['학생 유형'];
    const st = _currentAnalysisStatus();
    if (type === 'free' && !_formAgreeWindow() && st !== '조건부승인' && st !== '거부') return ['동의 기한'];
    return [];
}

// 저장 진입 세 곳(즉시발송·예약발송·조용히수정) 맨 앞. 미정이면 안내만 하고 멈춘다(잠긴 칸이 빠진 채 저장돼 AI 초안이 지워지는 일 방지).
function _requireStudentType() {
    const missing = _missingTypeWindow();
    if (!missing.length) return true;
    alert('아직 고르지 않은 것: ' + missing.join(' · '));
    return false;
}

// '다시'일 때 확인창·안내 문구(A4 + 새 기한)
function _agreeRestartNotice(merged) {
    const before = currentManageApp || {};
    const lines = [];
    const fromT = before.is_incentive_applicant === true ? '무료 분석' : '수강 희망';
    const toT = merged.is_incentive_applicant === true ? '무료 분석' : '수강 희망';
    if (fromT !== toT) lines.push(`학생 유형: ${fromT} → ${toT}`);
    const h = agreeBaseHours(merged);
    lines.push('보낸 뒤 기한을 바꾸면 지금부터 다시 계산돼요.');
    lines.push(`새 동의 기한: ${agreeWindowLabel(h)} (${_formatKstShort(Date.now() + h * 60 * 60 * 1000)}까지)`);
    return lines.join('\n');
}

// 0번 선택을 바꿀 때: 5만 원 할인 자동 채움(옛 토글 동작 그대로) → 기간 칸 처음 값 → 상태 다시 그리기
function _onStudentTypeChange() {
    const type = _formStudentType();
    const ctx = _promoToggleCtx || {};
    _syncPromoDiscount();
    // 기간 칸: 무료 분석으로 바꾸면 처음 값(처음 보내는 무료 분석은 기본값 없음), 수강 희망은 24
    document.querySelectorAll('#windowOptionsContainer input[name="agree_window"]').forEach(r => {
        r.checked = type === 'free'
            ? (ctx.freeWindowDefault != null && Number(r.value) === ctx.freeWindowDefault)
            : Number(r.value) === 24;
    });
    _applyTypeWindowState();
}

// 할인 칸의 5만 원 자동 채움(학생 유형 기준). 부르는 곳: 0번 선택 변경, 픽스데이 끄기(_setFixday).
// 픽스데이가 켜져 있으면 할인은 픽스데이가 정하므로 건드리지 않는다(할인 출처는 없음 | 5만 | 픽스데이 중 하나).
function _syncPromoDiscount() {
    if (_fixdayCtx && _fixdayCtx.visible && _fixdayCtx.on) return;
    const type = _formStudentType();
    const ctx = _promoToggleCtx || {};
    const status = _currentAnalysisStatus();
    const discountEl = document.getElementById('additional_discount');
    const reasonEl = document.querySelector('[name="discount_reason"]');
    if (discountEl && reasonEl && status !== '거부' && status !== '조건부승인') {
        const cur = parseInt(discountEl.value) || 0;
        const isAutoValue = cur === PROMO_DISCOUNT && reasonEl.value === PROMO_DISCOUNT_REASON;
        if (type === 'free') {
            // 5만 원보다 적으면 5만 원으로 올림(겹쳐 더하지 않음). 되돌릴 수 있게 원래 값을 기억.
            if (cur < PROMO_DISCOUNT) {
                ctx.auto = { prevAmount: cur, prevReason: reasonEl.value };
                discountEl.value = PROMO_DISCOUNT;
                reasonEl.value = PROMO_DISCOUNT_REASON;
            } else {
                ctx.auto = null;
            }
        } else if (ctx.auto && isAutoValue) {
            // 이번 화면에서 무료 분석을 고르며 올린 할인은 원래 값으로 되돌림(학생이 아직 못 본 금액)
            discountEl.value = ctx.auto.prevAmount;
            reasonEl.value = ctx.auto.prevReason;
            ctx.auto = null;
        } else if (!ctx.published && isAutoValue) {
            // 보내기 전: 무료 분석이라 자동으로 채워져 있던 5만 원만 뺀다(다른 할인은 유지)
            discountEl.value = 0;
            reasonEl.value = '';
        }
        // 보낸 학생을 수강 희망으로: 학생이 본 할인은 유지
        calculateModalPrice();
    }
}

// 0번 질문·기간 칸·추천 이유 칸·잠금·예약 버튼·안내를 한 번에 맞춘다.
// 부르는 곳: 처음 그릴 때, 0번·기간 변경, 결과 변경(selectStatus 끝), 시작일 변경, 수정 모드(editAnalysis 맨 끝).
function _applyTypeWindowState() {
    const box = document.getElementById('typeOptionsBox');
    if (!box) return;
    const ctx = _promoToggleCtx || {};
    const readOnlyNow = !!ctx.hasAnalysis && !_analysisEditing;   // 보낸 분석은 수정 모드에서만 바꾼다
    const locked = !!ctx.lockReason;
    const type = _formStudentType();
    const status = _currentAnalysisStatus();

    // 0번 선택
    box.querySelectorAll('input[name="student_type"]').forEach(r => {
        r.disabled = readOnlyNow || locked || !!ctx.restart;
        if (locked) r.checked = (r.value === ctx.savedType);
    });
    box.querySelectorAll('.type-option').forEach(o => {
        const on = o.dataset.value === type;
        o.style.background = on ? '#efeaf7' : '#ffffff';
        o.style.boxShadow = on ? 'inset 0 0 0 2px #7c68a8' : 'none';
        const t = o.querySelector('.type-option-title');
        if (t) t.style.color = on ? '#4c1d95' : '#475569';
    });
    const typeWrap = document.getElementById('typeOptionsContainer');
    if (typeWrap) {
        const off = readOnlyNow || locked || !!ctx.restart;
        typeWrap.style.pointerEvents = off ? 'none' : 'auto';
        typeWrap.style.opacity = (readOnlyNow || locked) ? '0.7' : '1';
    }

    // 동의 기한: 조건부승인·거부면 숨기고 disabled(필수 검사에 걸리지 않게). 수강 희망은 24 고정. 잠겼으면 저장값.
    const hideWindow = status === '조건부승인' || status === '거부';
    const wWrap = document.getElementById('windowOptionsWrap');
    if (wWrap) wWrap.style.display = hideWindow ? 'none' : '';
    const fixed = type !== 'free';
    document.querySelectorAll('#windowOptionsContainer input[name="agree_window"]').forEach(r => {
        if (locked) r.checked = Number(r.value) === Number(ctx.savedWindow);
        else if (type === 'enroll') r.checked = Number(r.value) === 24;
        r.disabled = hideWindow || readOnlyNow || locked || fixed;
        if (!hideWindow && !readOnlyNow && !locked && type === 'free') r.setAttribute('required', '');
        else r.removeAttribute('required');
    });
    const win = _formAgreeWindow();
    document.querySelectorAll('#windowOptionsContainer .window-option').forEach(o => {
        const on = !!win && Number(o.dataset.value) === Number(win);
        const dim = fixed && !on;
        o.style.background = on ? '#efeaf7' : '#ffffff';
        o.style.boxShadow = on ? 'inset 0 0 0 2px #7c68a8' : 'none';
        o.style.opacity = dim ? '0.45' : '1';
        const t = o.querySelector('.window-option-title');
        if (t) t.style.color = on ? '#4c1d95' : '#475569';
    });
    const winWrapInner = document.getElementById('windowOptionsContainer');
    if (winWrapInner) winWrapInner.style.pointerEvents = (readOnlyNow || locked || fixed) ? 'none' : 'auto';

    // 미정이면 아래 칸 잠금(K4). inert는 칸을 비활성으로 만들지 않아 저장 값에서 빠지지 않는다.
    const lockArea = document.getElementById('typeLockArea');
    if (lockArea) {
        const lockBelow = !type && !readOnlyNow;
        if (lockBelow) lockArea.setAttribute('inert', ''); else lockArea.removeAttribute('inert');
        lockArea.style.opacity = lockBelow ? '0.45' : '';
    }
    const missing = readOnlyNow ? [] : _missingTypeWindow();
    ['typeMissingNote', 'typeMissingBtnNote'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.display = missing.length ? '' : 'none';
        const txt = el.querySelector('.txt');
        if (txt) txt.textContent = '아직 고르지 않은 것: ' + missing.join(' · ');
    });

    // 6번 추천 이유: 무료 분석일 때만 보인다(필수 아님)
    const reasonGroup = document.getElementById('formGroup-reason');
    if (reasonGroup) reasonGroup.style.display = type === 'free' ? '' : 'none';
    const reasonEl = document.getElementById('analysis_recommend_reason');
    if (reasonEl) reasonEl.disabled = readOnlyNow;

    // 시계 판단: '다시'면 예약발송을 막고 새 기한을 안내한다
    const action = readOnlyNow ? 'none' : _currentClockAction();
    const scheduleBtn = document.getElementById('scheduleAnalysisBtn');
    if (scheduleBtn && !readOnlyNow) {
        const block = action === 'again';
        if (block) scheduleBtn.setAttribute('disabled', ''); else scheduleBtn.removeAttribute('disabled');
        scheduleBtn.style.opacity = block ? '0.5' : '1';
        scheduleBtn.style.cursor = block ? 'not-allowed' : 'pointer';
        scheduleBtn.title = block ? '유형이나 기한을 바꾼 경우에는 즉시발송이나 조용히수정만 쓸 수 있어요' : '';
    }
    const hint = document.getElementById('incentiveChangeHint');
    if (hint) {
        const show = action === 'again';
        hint.style.display = show ? 'block' : 'none';
        hint.textContent = show ? _agreeRestartNotice(_mergedAnalysisApp()).replace(/\n/g, ' · ') + ' · 예약발송은 쓸 수 없어요.' : '';
    }

    // K17: 고른 기한이 제안 시작일을 넘기면 경고
    const warn = document.getElementById('agreeStartWarn');
    if (warn) {
        let msg = '';
        const startYmd = document.getElementById('schedule_start')?.value || '';
        if (!readOnlyNow && status === '승인' && type && startYmd) {
            const h = agreeBaseHours(_mergedAnalysisApp());
            const dl = (action === 'first' || action === 'again') ? Date.now() + h * 60 * 60 * 1000 : agreeDeadline(currentManageApp || {});
            const startMs = new Date(startYmd + 'T00:00:00+09:00').getTime();
            if (!isNaN(dl) && !isNaN(startMs) && dl > startMs) {
                msg = `동의 기한(${_formatKstShort(dl)}까지)이 시작일(${startYmd})을 넘겨요. 기한을 줄이거나 시작일을 확인해 주세요.`;
            }
        }
        warn.style.display = msg ? 'block' : 'none';
        warn.textContent = msg;
    }
}

// ===== AI 피드백 재생성 (개별분석 다시 제작) =====
const N8N_REGEN_WEBHOOK = 'https://eontoefl.app.n8n.cloud/webhook/eontoefl-application-webhook';

// ===== 추천 일정 (n8n이 계산해 applications.analysis_schedule_suggest에 저장) =====
// 화면 칸에만 채운다. 실제 반영은 기존 저장 버튼(saveModalAnalysis)으로만.
const _schedSuggested = new Set(); // 추천값으로 채운 칸
const _schedTouched = new Set();   // 이번에 관리자가 직접 바꾼 칸
let _schedApplying = false;        // 코드가 칸을 바꾸는 중(관리자 조작으로 세지 않음)

function _parseScheduleSuggest(v) {
    if (!v) return null;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return null; } }
    return (v && typeof v === 'object' && v.schedule_start) ? v : null;
}

// overwrite=false: 빈칸만 채움(처음 열 때) / true: 전부 새 값으로(다시 만들기 결과)
function applyScheduleSuggestToForm(sug, overwrite) {
    if (!sug) return false;
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (!el || el.disabled) return;
        if (!overwrite && el.value) return;
        el.value = val || '';
        _schedSuggested.add(id);
    };
    _schedApplying = true;
    try {
        setLearningMode(sug.self_paced ? 'selfpaced' : 'regular');
        _schedSuggested.add('self_paced');
        if (!sug.self_paced) {
            setProgramSegment('duration', sug.program_duration === 'standard' ? 'standard' : 'fast', true);
            setProgramSegment('track', sug.program_track === 'australia' ? 'australia' : 'regular', true);
        }
        _schedSuggested.add('program_duration');
        setVal('schedule_start', sug.schedule_start);
        setVal('self_paced_end_date', sug.self_paced_end_date);
        const corrEl = document.getElementById('correction_enabled');
        if (corrEl && (corrEl.value === 'true') !== !!sug.correction_enabled) toggleOptionSwitch('correction_enabled');
        _schedSuggested.add('correction_enabled');
        setVal('correction_start_date', sug.correction_start_date);
        setVal('correction_end_date', sug.correction_end_date);
        syncLearningModeUI();
        if (!sug.self_paced) calculateModalEndDate();
        toggleCorrectionStartDate();
        calculateModalPrice();
    } finally {
        _schedApplying = false;
    }
    const msg = overwrite
        ? '다시 만들기 결과에 맞춰 일정 칸도 새 계산값으로 바뀌었어요. 저장해야 반영돼요.'
        : '추천 일정으로 미리 채웠어요' + (sug.plan_id ? ' (' + sug.plan_id + (sug.label ? ' · ' + sug.label : '') + ')' : '') + '. 저장해야 반영돼요.';
    let note = document.getElementById('schedSuggestNote');
    const group = document.getElementById('formGroup-program');
    if (!note && group) {
        note = document.createElement('div');
        note.id = 'schedSuggestNote';
        note.style.cssText = 'background:#efeaf7; color:#5b4a7d; border-radius:10px; padding:10px 14px; font-size:12px; margin-bottom:10px; line-height:1.5;';
        const label = group.querySelector('.form-label');
        if (label && label.nextSibling) group.insertBefore(note, label.nextSibling); else group.appendChild(note);
    }
    if (note) note.innerHTML = '<i class="fas fa-calendar-check" style="margin-right:6px;"></i>' + msg;
    return true;
}

// 다시 만들기 때 n8n에 보낼 일정 칸 값.
// 코스 선택(학습 방식·기간·첨삭 켜짐)은 추천값으로 채웠거나/관리자가 바꿨거나/DB에 저장된 값이면 보낸다.
// 날짜 칸은 관리자가 직접 바꿨거나 DB에 저장된 값일 때만 보낸다(추천 날짜는 코스가 바뀌면 안 맞으므로 코드가 다시 계산).
function collectScheduleOverrides(app) {
    const ov = {};
    const val = (id) => (document.getElementById(id)?.value || '');
    const DATE_IDS = ['schedule_start', 'self_paced_end_date', 'correction_start_date', 'correction_end_date'];
    const known = (id, dbHas) => _schedTouched.has(id) || dbHas || (!DATE_IDS.includes(id) && _schedSuggested.has(id));
    const hasProgram = !!(app && app.schedule_start);
    if (val('schedule_start') && known('schedule_start', !!(app && app.schedule_start))) ov.schedule_start = val('schedule_start');
    if (known('self_paced', hasProgram || !!(app && app.self_paced))) ov.self_paced = val('self_paced') === 'true';
    if (ov.self_paced === true) {
        if (val('self_paced_end_date') && known('self_paced_end_date', !!(app && app.self_paced_end_date))) ov.self_paced_end_date = val('self_paced_end_date');
    } else if (val('program_duration') && known('program_duration', !!(app && app.assigned_program))) {
        ov.program_duration = val('program_duration');
    }
    if (known('correction_enabled', !!(app && (app.correction_enabled || app.correction_start_date)))) ov.correction_enabled = val('correction_enabled') === 'true';
    if (ov.correction_enabled === true) {
        if (val('correction_start_date') && known('correction_start_date', !!(app && app.correction_start_date))) ov.correction_start_date = val('correction_start_date');
        if (val('correction_end_date') && known('correction_end_date', !!(app && app.correction_end_date))) ov.correction_end_date = val('correction_end_date');
    }
    if (ov.self_paced === false && !ov.program_duration) delete ov.self_paced;
    return ov;
}

async function regenerateAnalysis() {
    if (!currentManageApp) return;
    const fb = (document.getElementById('regenFeedback')?.value || '').trim();
    if (!fb) { alert('피드백을 입력해주세요. (예: 인사말을 더 짧게 / 첨삭 설득을 더 강하게)'); return; }
    const box = document.getElementById('analysis_content');
    const prev = box ? box.value : (currentManageApp.analysis_content || '');
    if (!confirm('입력한 피드백을 반영해서 개별분석을 다시 만들까요?\n\n1~2분 걸리고, 완료되면 위 분석칸이 새 내용으로 바뀝니다. (원본은 저장 전까지 안 바뀌어요)\n\n일정·코스는 지금 관리 화면 칸 값 기준으로 다시 계산돼요. 글 내용 수정만 피드백에 적어주세요.')) return;

    const appId = currentManageApp.id;
    showRegenOverlay(true);
    try {
        // 0) 신청서를 DB에서 새로 읽어 보낸다. 창을 연 뒤 다른 화면(신청서 수정 등)에서 고친 값(예: 마지막 응시 가능일)이
        //    옛 값으로 n8n에 가지 않게 한다(2026-11-26 이민하님 사례). 못 읽으면 창을 열 때 읽은 값으로 보낸다.
        let freshApp = null;
        try {
            const row = await supabaseAPI.getById('applications', appId);
            freshApp = Array.isArray(row) ? row[0] : row;
        } catch (e) { console.warn('다시 만들기 전 신청서 새로 읽기 실패 — 창을 열 때 값으로 보냄:', e); }
        const sourceApp = freshApp || currentManageApp;
        const scheduleOverrides = collectScheduleOverrides(sourceApp);
        // 1) 결과 서랍 비우기
        await supabaseAPI.patch('applications', appId, { analysis_regen_result: null });
        // 2) 재생성 요청 (fire-and-forget: 응답은 안 기다림, 결과는 서랍으로 옴)
        const requestedAt = new Date().toISOString();
        fetch(N8N_REGEN_WEBHOOK, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            // prev_reason: 저장된 값이 아니라 지금 화면의 6번 칸 값(아직 저장 안 한 수정 포함)
            body: JSON.stringify({ ...sourceApp, mode: 'regenerate', feedback: fb, prev_analysis: prev, prev_reason: (document.getElementById('analysis_recommend_reason')?.value || ''), schedule_overrides: scheduleOverrides })
        }).catch(() => {});
        // 3) 서랍 폴링 (최대 8분)
        const started = Date.now();
        let result = null, resultRow = null;
        while (Date.now() - started < 8 * 60 * 1000) {
            await new Promise(r => setTimeout(r, 5000));
            const row = await supabaseAPI.getById('applications', appId);
            const r = Array.isArray(row) ? row[0] : row;
            if (r && r.analysis_regen_result) { result = r.analysis_regen_result; resultRow = r; break; }
        }
        if (!result) throw new Error('시간 초과. 잠시 후 다시 시도해주세요.');
        // 4) 분석칸에 채우고 서랍 정리. 결과 끝의 [[추천이유]] 블록은 떼어 6번 칸에 넣는다(블록이 없으면 6번은 그대로).
        const split = _splitRecommendReason(result);
        if (box) box.value = split.body;
        if (split.reason !== null) {
            const rEl = document.getElementById('analysis_recommend_reason');
            if (rEl) rEl.value = split.reason;
        }
        // 일정 칸도 이번 다시 만들기의 추천 일정으로 갱신(저장 전이라 되돌릴 수 있음)
        const newSug = _parseScheduleSuggest(resultRow && resultRow.analysis_schedule_suggest);
        if (newSug && (!newSug.computed_at || newSug.computed_at >= requestedAt)) applyScheduleSuggestToForm(newSug, true);
        const fbEl = document.getElementById('regenFeedback'); if (fbEl) fbEl.value = '';
        await supabaseAPI.patch('applications', appId, { analysis_regen_result: null });
        showRegenOverlay(false);
        alert('✅ 다시 제작 완료! 분석칸을 확인하고, 맘에 들면 저장해주세요.');
    } catch (e) {
        showRegenOverlay(false);
        alert('❌ 다시 제작 실패: ' + (e.message || e));
    }
}

// 다시 만들기 결과에서 [[추천이유]]…[[/추천이유]] 블록을 떼어낸다. 블록이 여러 개면 마지막 것. 없으면 reason=null.
function _splitRecommendReason(text) {
    const s = String(text || '');
    const re = /\[\[추천이유\]\]([\s\S]*?)\[\[\/추천이유\]\]/g;
    let m, last = null;
    while ((m = re.exec(s)) !== null) last = m[1];
    if (last === null) return { body: s, reason: null };
    // 블록 자리만 지운다. 본문의 섹션 사이 빈 줄(n8n이 넣는 여러 줄)은 건드리지 않는다.
    let body = s;
    let m2;
    while ((m2 = /\[\[추천이유\]\][\s\S]*?\[\[\/추천이유\]\]/.exec(body)) !== null) {
        const before = body.slice(0, m2.index).replace(/\s+$/, '');
        const after = body.slice(m2.index + m2[0].length).replace(/^\s+/, '');
        body = before && after ? before + '\n\n' + after : (before || after);
    }
    return { body, reason: last.trim() };
}

function showRegenOverlay(on) {
    let ov = document.getElementById('regenOverlay');
    if (on) {
        if (!ov) {
            ov = document.createElement('div');
            ov.id = 'regenOverlay';
            ov.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(30,20,50,0.6);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;';
            ov.innerHTML = '<div style="width:52px;height:52px;border:5px solid rgba(255,255,255,0.33);border-top-color:#fff;border-radius:50%;animation:regenSpin 0.9s linear infinite;"></div>'
                + '<div style="color:#fff;font-size:15px;font-weight:600;">AI가 피드백 반영해서 다시 만드는 중… (1~2분)</div>'
                + '<div style="color:rgba(255,255,255,0.8);font-size:12px;">이 창을 닫지 말고 잠시만 기다려주세요</div>';
            const st = document.createElement('style');
            st.textContent = '@keyframes regenSpin{to{transform:rotate(360deg)}}';
            ov.appendChild(st);
            document.body.appendChild(ov);
        }
        ov.style.display = 'flex';
    } else if (ov) { ov.remove(); }
}

// ===== 개별분석 동의 기한 다시 열기 (텔레그램 '재개 승인'과 같은 결과) =====
// 학생이 요청하지 않아도 관리자가 열 수 있다. 누가 열든 결과는 같다:
//  - 동의 기한: 지금부터 24시간(유형 무관) → analysis_deadline_override
//  - 시작일이 가까우면 다가오는 일요일로(_computeStartShift). 끝나는 날·첨삭·연장 날짜 함께 이동.
//    테스트룸 첨삭 일정표는 DB 규칙(applications_sync_correction_schedule)이 신청서 날짜를 따라 맞춘다.
//  - 마감 리마인드(일반·프로모션) 다시 준비
//  - 학생의 '이어서 진행 요청'(동의 단계)이 있으면 정리 + 재개 안내 알림톡(50242), 없으면 조용히
// '재개 승인됨' 기록(resume_approved_*)은 서버 전용 칸이라 남기지 않는다(후속메일만 사용).
async function reopenAnalysisDeadline() {
    if (!currentManageApp) return;
    // 텔레그램에서 먼저 처리했을 수 있으니 최신 행으로 판단
    let app = currentManageApp;
    try { app = (await supabaseAPI.getById('applications', currentManageApp.id)) || currentManageApp; } catch (e) { /* 화면 값으로 진행 */ }
    if (app.analysis_status !== '승인' || app.student_agreed_at) {
        alert('지금은 기한을 다시 열 수 있는 상태가 아니에요.\n(개별분석 "승인" 발송 + 학생 미동의 상태에서만 가능합니다.)');
        return;
    }

    const deadlineMs = Date.now() + 24 * 60 * 60 * 1000;
    const shift = _computeStartShift(app);
    const requested = !!app.resume_requested_at && app.resume_stage === '동의';
    const confirmLines = [
        `${app.name || ''}님의 동의 기한을 지금부터 24시간(${_formatKstShort(deadlineMs)}까지)으로 다시 열까요?`,
        shift.moved
            ? `시작일 ${shift.oldStart} → ${shift.newStart} (끝나는 날·첨삭 날짜도 함께 이동)`
            : '시작일은 그대로예요.',
        requested
            ? '학생이 재개를 요청해 둔 상태라 "진행 재개 안내" 알림톡이 발송돼요.'
            : '알림톡은 보내지 않아요.'
    ];
    if (!confirm(confirmLines.join('\n\n'))) return;

    const patch = {
        analysis_deadline_override: new Date(deadlineMs).toISOString(),
        analysis_agree_reminder_sent_at: null,   // 일반 리마인드 재무장
        incentive_warning_sent_at: null,         // 프로모션 리마인드 재무장
        ...(shift.moved ? shift.updates : {})
    };
    if (requested) patch.resume_requested_at = null;

    try {
        let saved;
        if (requested) {
            // 같은 요청이 아직 남아 있을 때만 저장(텔레그램과 동시에 처리돼도 한 번만)
            const url = `${SUPABASE_URL}/rest/v1/applications?id=eq.${app.id}`
                + `&resume_requested_at=eq.${encodeURIComponent(app.resume_requested_at)}`;
            const resp = await fetch(url, {
                method: 'PATCH',
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'return=representation'
                },
                body: JSON.stringify(patch)
            });
            if (!resp.ok) throw new Error(`저장 실패: ${resp.status}`);
            const rows = await resp.json();
            if (!Array.isArray(rows) || rows.length === 0) {
                alert('이 재개 요청은 이미 다른 곳(텔레그램)에서 처리됐어요. 최신 상태로 다시 불러올게요.');
                await openManageModal(app.id);
                switchModalTab('analysis');
                return;
            }
            saved = rows[0];
        } else {
            saved = await supabaseAPI.patch('applications', app.id, patch);
        }

        if (requested) {
            try {
                await sendKakaoAlimTalk('resume_approved', {
                    name: saved.name || app.name,
                    phone: saved.phone || app.phone,
                    app_id: app.id,
                    deadline: _formatResumeDeadline(deadlineMs)
                });
            } catch (e) { console.warn('재개 안내 알림톡 발송 실패:', e); }
        }

        alert('✅ 동의 기한을 다시 열었어요.\n\n'
            + `새 기한: ${_formatKstShort(deadlineMs)}`
            + (shift.moved ? `\n시작일: ${shift.oldStart} → ${shift.newStart}` : '')
            + (requested ? '\n📢 진행 재개 안내 알림톡을 보냈어요.' : ''));
        await openManageModal(app.id);   // 최신 데이터로 모달 재로드
        switchModalTab('analysis');
    } catch (e) {
        alert('기한 다시 열기 실패: ' + (e.message || e));
    }
}

// 재개 안내 알림톡(50242)의 기한 표기 'M월 D일 HH:MM' (텔레그램 formatDeadlineKST와 같은 형식)
function _formatResumeDeadline(ms) {
    const kst = new Date(ms + 9 * 60 * 60 * 1000);
    const hh = String(kst.getUTCHours()).padStart(2, '0');
    const mm = String(kst.getUTCMinutes()).padStart(2, '0');
    return `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 ${hh}:${mm}`;
}

// 모달 열기
async function openManageModal(appId) {
    try {
        // 데이터 로드 (픽스데이 상태도 같이. 조회가 실패하면 닫힘으로 처리되어 나머지는 그대로)
        const [app, fxStatus] = await Promise.all([
            supabaseAPI.getById('applications', appId),
            (typeof fetchFixdayStatus === 'function') ? fetchFixdayStatus() : Promise.resolve(null)
        ]);
        if (!app) {
            alert('❌ 신청서를 불러올 수 없습니다.');
            return;
        }
        currentManageApp = app;
        _fixdayStatus = fxStatus;
        _fixdayNames = [];
        const _openRound = (typeof fixdayOpenRoundId === 'function') ? fixdayOpenRoundId(fxStatus) : null;
        if (_openRound) {
            try {
                _fixdayNames = await supabaseAPI.query('applications', {
                    'fixday_round_id': `eq.${_openRound}`, 'deposit_confirmed_by_admin': 'eq.true',
                    'select': 'name,deleted', 'order': 'deposit_confirmed_by_admin_at.asc'
                }) || [];
            } catch (e) { console.warn('[fixday] 등록 이름 조회 실패(무시):', e); }
        }

        // 연장 시작일 자동값(진도 기반) 미리 계산 — 연장 미적용 학생만
        if (app.correction_enabled && !(app.extension_enabled && app.extension_start_date)) {
            try { app._computedExtStart = await _computeExtStartForModal(app); } catch (e) { console.warn(e); }
        }

        // 모달 표시
        document.getElementById('manageModal').style.display = 'flex';
        document.getElementById('modalStudentName').textContent = app.name;
        
        // 첫 번째 탭 로드
        switchModalTab('info');
    } catch (error) {
        console.error('Error opening modal:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// 모달 닫기
function closeManageModal() {
    document.getElementById('manageModal').style.display = 'none';
    currentManageApp = null;
    
    // 목록 새로고침
    if (typeof loadApplications === 'function') {
        loadApplications();
    }
}

// 탭 전환
function switchModalTab(tabName) {
    // 탭 버튼 활성화
    document.querySelectorAll('.modal-tab').forEach(tab => {
        tab.classList.remove('active');
    });
    const targetTab = document.querySelector(`[data-modal-tab="${tabName}"]`);
    if (targetTab) {
        targetTab.classList.add('active');
    }
    
    // 탭 컨텐츠 표시
    document.querySelectorAll('.modal-tab-content').forEach(content => {
        content.style.display = 'none';
    });
    const targetContent = document.getElementById(`modalTab${tabName.charAt(0).toUpperCase() + tabName.slice(1)}`);
    if (targetContent) {
        targetContent.style.display = 'block';
    }
    
    // 탭 내용 로드
    loadModalTab(tabName);
}

// 탭 내용 로드
function loadModalTab(tabName) {
    if (!currentManageApp) return;
    
    switch(tabName) {
        case 'info':
            loadModalInfoTab(currentManageApp);
            break;
        case 'analysis':
            loadModalAnalysisTab(currentManageApp);
            break;
        case 'contract':
            loadModalContractTab(currentManageApp);
            break;
        case 'usage':
            loadModalUsageTab(currentManageApp);
            break;
        case 'shipping':
            loadModalShippingTab(currentManageApp);
            break;
    }
}

// ===== 기본정보 TXT 다운로드 =====
function downloadInfoTxt() {
    const app = currentManageApp;
    if (!app) return;

    let lines = [];
    lines.push('=== 기본 정보 ===');
    lines.push(`이름 : ${app.name || '-'}`);
    lines.push(`전화번호 : ${app.phone || '-'}`);
    lines.push(`이메일 : ${app.email || '-'}`);
    lines.push(`직업 : ${app.occupation || '-'}`);
    lines.push(`주소 : ${app.address || '-'}`);
    lines.push(`환불 계좌 : ${(app.bank_name || app.account_number || app.account_holder) ? [app.bank_name, app.account_number, app.account_holder].filter(Boolean).join(' ') : (app.bank_account || '-')}`);
    lines.push(`신청일 : ${app.submitted_date ? new Date(app.submitted_date).toLocaleString('ko-KR') : '-'}`);
    lines.push(`현재 단계 : STEP ${app.current_step || 1}`);

    lines.push('');
    lines.push('=== 현재 토플 점수 ===');
    if (app.has_toefl_score === 'yes') {
        if (app.score_version === 'new' || app.score_total_new || app.score_reading_new) {
            lines.push('버전 : 개정후');
            lines.push(`Overall : ${app.score_total_new || '-'}`);
            lines.push(`Reading : ${app.score_reading_new || '-'}`);
            lines.push(`Listening : ${app.score_listening_new || '-'}`);
            lines.push(`Speaking : ${app.score_speaking_new || '-'}`);
            lines.push(`Writing : ${app.score_writing_new || '-'}`);
        } else {
            lines.push('버전 : 개정전');
            lines.push(`Overall : ${app.score_total_old || '-'}`);
            lines.push(`Reading : ${app.score_reading_old || '-'}`);
            lines.push(`Listening : ${app.score_listening_old || '-'}`);
            lines.push(`Speaking : ${app.score_speaking_old || '-'}`);
            lines.push(`Writing : ${app.score_writing_old || '-'}`);
        }
        if (app.score_history) lines.push(`점수 관련 상세 설명 : ${app.score_history}`);
    } else {
        lines.push('TOEFL 응시 여부 : 없음');
        lines.push('');
        lines.push('Q1: What are your hobbies or interests, and why do you enjoy them?');
        lines.push(`A1: ${app.writing_sample_1 || '-'}`);
        lines.push('');
        lines.push('Q2: Describe a challenge you faced recently and how you dealt with it.');
        lines.push(`A2: ${app.writing_sample_2 || '-'}`);
    }

    lines.push('');
    lines.push('=== 학습 현황 ===');
    lines.push(`현재 공부 방법 : ${app.current_study_method || '-'}`);
    lines.push(`하루 평균 공부 시간 : ${app.daily_study_time || '-'}`);

    lines.push('');
    lines.push('=== 목표 점수 ===');
    if (app.no_target_score) {
        lines.push('목표 점수 : 없음 (고고익선)');
    } else if (app.target_version === 'new' || app.target_cutoff_new || app.target_reading_new) {
        lines.push('버전 : 일반 토플 (1-6 레벨)');
        lines.push(`커트라인 (Total) : ${app.target_cutoff_new || '-'}`);
        lines.push(`Reading : ${app.target_reading_new || '-'}`);
        lines.push(`Listening : ${app.target_listening_new || '-'}`);
        lines.push(`Writing : ${app.target_writing_new || '-'}`);
        lines.push(`Speaking : ${app.target_speaking_new || '-'}`);
    } else if (app.target_cutoff_old || app.target_reading_old) {
        lines.push('버전 : 호주 토플 (0-120점)');
        lines.push(`커트라인 (Total) : ${app.target_cutoff_old || '-'}`);
        lines.push(`Reading : ${app.target_reading_old || '-'}`);
        lines.push(`Listening : ${app.target_listening_old || '-'}`);
        lines.push(`Speaking : ${app.target_speaking_old || '-'}`);
        lines.push(`Writing : ${app.target_writing_old || '-'}`);
    } else if (app.target_score) {
        lines.push(`목표 점수 : ${app.target_score}점`);
    } else {
        lines.push('목표 점수 : 미입력');
    }
    if (app.target_note) lines.push(`개인 희망 점수 및 추가 설명 : ${app.target_note}`);

    lines.push('');
    lines.push('=== 마감 기한 ===');
    lines.push(`마지막 응시 가능일 : ${app.submission_deadline || '-'}`);
    lines.push(`희망 완료일 : ${app.preferred_completion || '-'}`);

    if (app.toefl_reason) {
        lines.push('');
        lines.push('=== 토플이 필요한 이유 ===');
        lines.push(`목적 : ${app.toefl_reason}`);
        if (app.is_au_nz_direct_submit === 'yes') {
            lines.push(`호주/뉴질랜드 직접 제출 : 예`);
        }
        if (app.toefl_reason_detail) {
            lines.push(`상세 설명 : ${app.toefl_reason_detail}`);
        }
    }

    lines.push('');
    lines.push('=== 기억에 남는 블로그 글 ===');
    lines.push(app.memorable_blog_content || '-');

    lines.push('');
    lines.push('=== 프로그램 및 일정 ===');
    lines.push(`희망 프로그램 : ${app.preferred_program || '-'}`);
    lines.push(`스라첨삭 신청 : ${app.preferred_correction === '신청희망' ? '신청희망' : app.preferred_correction === '신청' ? '신청희망' : app.preferred_correction || '미선택'}`);
    lines.push(`희망하는 챌린지 시작일 : ${app.preferred_start_date || '-'}`);
    lines.push(`포기/조절할 것 : ${app.give_up_plan || '-'}`);
    lines.push(`챌린지를 알린/알릴 사람 : ${app.tell_plan || '-'}`);
    lines.push(`노트북/데스크탑 보유 여부 : ${app.program_note || '-'}`);

    lines.push('');
    lines.push('=== 유입 경로 ===');
    let refParts = [];
    if (app.referral_search_keyword) refParts.push(`검색: ${app.referral_search_keyword}`);
    if (app.referral_social_media) refParts.push(`SNS: ${app.referral_social_media}`);
    if (app.referral_from_friend === 'yes') refParts.push(`지인 추천${app.referral_friend_name ? ' (' + app.referral_friend_name + ')' : ''}`);
    if (app.referral_other) refParts.push(app.referral_other);
    lines.push(refParts.length > 0 ? refParts.join(' / ') : '-');

    lines.push('');
    lines.push('=== 추가 전달 사항 ===');
    lines.push(app.additional_notes || '-');

    const text = lines.join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${app.name || '학생'}_기본정보.txt`;
    a.click();
    URL.revokeObjectURL(url);
}

// ===== 상단 요약 카드 "한눈에 보기" (기본정보 · 개별분석 탭 공용) =====
// collapsible=true 이면 헤더 클릭으로 접기/펼치기(기본 접힘).
function buildSummaryCard(app, collapsible) {
    const _dash = (v) => (v === null || v === undefined || v === '') ? '-' : v;

    // 현재 단계 = 직업/신분
    const summaryStage = app.occupation || '-';

    // 현재 토플 점수: R / L / S / W = Overall (개정후/개정전), 미응시면 '미응시'
    let summaryScore = '미응시';
    if (app.has_toefl_score === 'yes') {
        const isNew = app.score_version === 'new' || app.score_total_new || app.score_reading_new;
        const sr = isNew ? app.score_reading_new   : app.score_reading_old;
        const sl = isNew ? app.score_listening_new : app.score_listening_old;
        const ss = isNew ? app.score_speaking_new  : app.score_speaking_old;
        const sw = isNew ? app.score_writing_new   : app.score_writing_old;
        const so = isNew ? app.score_total_new     : app.score_total_old;
        summaryScore = `${_dash(sr)} / ${_dash(sl)} / ${_dash(ss)} / ${_dash(sw)}`
            + ((so !== null && so !== undefined && so !== '') ? ` = ${so}` : '');
    }

    // 하루 공부시간
    const summaryStudy = app.daily_study_time || '-';

    // 목표 점수(커트라인 단일값)
    let summaryTarget;
    if (app.no_target_score) {
        summaryTarget = '없음 (고고익선 🚀)';
    } else {
        const cut = app.target_cutoff_new || app.target_cutoff_old || app.target_score;
        summaryTarget = (cut !== null && cut !== undefined && cut !== '') ? String(cut) : '미입력';
    }

    // 마감기한: 희망 완료일 ~ 마지막 응시 가능일 + 오늘 기준 상대표기
    const relFromToday = (ds) => {
        if (!ds) return '';
        const d = new Date(ds);
        if (isNaN(d.getTime())) return '';
        const t = new Date();
        const a = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
        const b = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
        const days = Math.round((b - a) / 86400000);
        if (days < 0) return '지남';
        if (days === 0) return '오늘';
        if (days < 7) return `약 ${days}일 뒤`;
        if (days < 30) return `약 ${Math.round(days / 7)}주 뒤`;
        return `약 ${Math.round(days / 30.44)}개월 뒤`;
    };
    const dlStart = app.preferred_completion || '';
    const dlEnd = app.submission_deadline || '';
    let summaryDeadline = '-';
    let summaryDeadlineRel = '';
    if (dlStart && dlEnd) {
        summaryDeadline = `${dlStart} ~ ${dlEnd}`;
        const rs = relFromToday(dlStart), re = relFromToday(dlEnd);
        if (rs || re) summaryDeadlineRel = `(${rs} ~ ${re})`;
    } else if (dlStart || dlEnd) {
        const only = dlStart || dlEnd;
        summaryDeadline = only;
        const ro = relFromToday(only);
        if (ro) summaryDeadlineRel = `(${ro})`;
    }

    // 첨삭 희망
    const summaryCorr = (app.preferred_correction === '신청희망' || app.preferred_correction === '신청') ? 'O' : 'X';

    const _sRow = (label, valueHtml) =>
        `<div style="color:#9b8a9b; font-weight:600;">${label}</div><div style="color:#1e293b; font-weight:600; word-break:break-word;">${valueHtml}</div>`;

    const grid = `
        <div style="display:grid; grid-template-columns:max-content 1fr; gap:9px 16px; font-size:14px; align-items:baseline;">
            ${_sRow('현재 단계', summaryStage)}
            ${_sRow('현재 토플 점수', summaryScore)}
            ${_sRow('하루 공부시간', summaryStudy)}
            ${_sRow('목표 점수', summaryTarget)}
            ${_sRow('마감기한', summaryDeadline + (summaryDeadlineRel ? ` <span style="color:#94a3b8; font-weight:500; font-size:12px;">${summaryDeadlineRel}</span>` : ''))}
            ${_sRow('첨삭 희망', `<span style="font-weight:700; color:${summaryCorr === 'O' ? '#2563eb' : '#94a3b8'};">${summaryCorr}</span>`)}
        </div>`;

    if (!collapsible) {
        return `
        <div style="background:#faf7fa; border:1px solid #ece2ec; border-radius:14px; padding:16px 18px; margin-bottom:16px;">
            <div style="display:flex; align-items:center; gap:7px; font-weight:700; font-size:13px; color:#7a5c7a; margin-bottom:12px; letter-spacing:-0.01em;">
                <i class="fas fa-clipboard-list" style="font-size:12px;"></i> 한눈에 보기
            </div>
            ${grid}
        </div>`;
    }

    // 접기/펼치기 버전 (기본 접힘)
    return `
        <div style="background:#faf7fa; border:1px solid #ece2ec; border-radius:14px; padding:12px 18px; margin-bottom:16px;">
            <button type="button" onclick="toggleSummaryCard(this)"
                    style="display:flex; align-items:center; justify-content:space-between; width:100%; background:none; border:none; padding:0; cursor:pointer; font-family:inherit;">
                <span style="display:flex; align-items:center; gap:7px; font-weight:700; font-size:13px; color:#7a5c7a; letter-spacing:-0.01em;">
                    <i class="fas fa-clipboard-list" style="font-size:12px;"></i> 한눈에 보기
                </span>
                <i class="fas fa-chevron-down summary-chev" style="font-size:12px; color:#9b8a9b; transition:transform 0.2s; transform:rotate(-90deg);"></i>
            </button>
            <div class="summary-card-body" style="display:none; margin-top:12px;">
                ${grid}
            </div>
        </div>`;
}

// 요약 카드 접기/펼치기 토글
function toggleSummaryCard(btn) {
    const wrap = btn.parentElement;
    const body = wrap.querySelector('.summary-card-body');
    const chev = btn.querySelector('.summary-chev');
    if (!body) return;
    const willOpen = body.style.display === 'none';
    body.style.display = willOpen ? '' : 'none';
    if (chev) chev.style.transform = willOpen ? 'rotate(0deg)' : 'rotate(-90deg)';
}

// ===== 기본정보 탭 =====
function loadModalInfoTab(app) {
    const container = document.getElementById('modalTabInfo');
    
    // 현재 점수 (개정전/개정후 구분)
    let currentScoreHTML = '';
    if (app.has_toefl_score === 'yes') {
        if (app.score_version === 'new' || app.score_total_new || app.score_reading_new) {
            currentScoreHTML = `
                <div class="info-item"><label>Overall</label><div>${app.score_total_new || '-'}</div></div>
                <div class="info-item"><label>Reading</label><div>${app.score_reading_new || '-'}</div></div>
                <div class="info-item"><label>Listening</label><div>${app.score_listening_new || '-'}</div></div>
                <div class="info-item"><label>Speaking</label><div>${app.score_speaking_new || '-'}</div></div>
                <div class="info-item"><label>Writing</label><div>${app.score_writing_new || '-'}</div></div>
            `;
        } else {
            currentScoreHTML = `
                <div class="info-item"><label>Overall</label><div>${app.score_total_old || '-'}</div></div>
                <div class="info-item"><label>Reading</label><div>${app.score_reading_old || '-'}</div></div>
                <div class="info-item"><label>Listening</label><div>${app.score_listening_old || '-'}</div></div>
                <div class="info-item"><label>Speaking</label><div>${app.score_speaking_old || '-'}</div></div>
                <div class="info-item"><label>Writing</label><div>${app.score_writing_old || '-'}</div></div>
            `;
        }
    }

    // 목표 점수 (개정전/개정후 구분)
    let targetScoreHTML = '';
    // 값이 입력된 항목만 렌더 (빈 칸은 표시하지 않음)
    const buildScoreRows = (rows) => rows
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([l, v]) => `<div class="info-item"><label>${l}</label><div>${v}</div></div>`)
        .join('');
    if (app.no_target_score) {
        targetScoreHTML = `<div class="info-item"><label>목표 점수</label><div>없음 (고고익선 🚀)</div></div>`;
    } else if (app.target_version === 'new' || app.target_cutoff_new || app.target_reading_new) {
        targetScoreHTML = buildScoreRows([
            ['커트라인', app.target_cutoff_new],
            ['Reading', app.target_reading_new],
            ['Listening', app.target_listening_new],
            ['Writing', app.target_writing_new],
            ['Speaking', app.target_speaking_new],
        ]) || `<div class="info-item"><label>목표 점수</label><div>미입력</div></div>`;
    } else if (app.target_cutoff_old || app.target_reading_old) {
        targetScoreHTML = buildScoreRows([
            ['커트라인', app.target_cutoff_old],
            ['Reading', app.target_reading_old],
            ['Listening', app.target_listening_old],
            ['Speaking', app.target_speaking_old],
            ['Writing', app.target_writing_old],
        ]) || `<div class="info-item"><label>목표 점수</label><div>미입력</div></div>`;
    } else if (app.target_score) {
        // 입문서 신청자용 (단순 숫자 입력)
        targetScoreHTML = `<div class="info-item"><label>목표 점수</label><div>${app.target_score}점</div></div>`;
    } else {
        targetScoreHTML = `<div class="info-item"><label>목표 점수</label><div>미입력</div></div>`;
    }

    // 유입 경로 정리
    let referralParts = [];
    if (app.referral_search_keyword) referralParts.push(`검색: ${app.referral_search_keyword}`);
    if (app.referral_social_media) referralParts.push(`SNS: ${app.referral_social_media}`);
    if (app.referral_from_friend === 'yes') referralParts.push(`지인 추천${app.referral_friend_name ? ' (' + app.referral_friend_name + ')' : ''}`);
    if (app.referral_other) referralParts.push(app.referral_other);

    // 상단 요약 카드 (기본정보 탭: 항상 펼침)
    const summaryCardHTML = buildSummaryCard(app, false);

    container.innerHTML = `
        ${summaryCardHTML}
        <div style="display:flex; justify-content:flex-end; margin-bottom:12px;">
            <button onclick="downloadInfoTxt()" style="display:inline-flex; align-items:center; gap:6px; padding:8px 16px; background:#f1f5f9; border:none; border-radius:8px; font-size:13px; font-weight:600; color:#475569; cursor:pointer; font-family:inherit; transition:0.15s;" onmouseover="this.style.background='#e2e8f0'" onmouseout="this.style.background='#f1f5f9'">
                <i class="fas fa-download" style="font-size:12px;"></i> TXT 다운로드
            </button>
        </div>
        <!-- 1. 기본 정보 & 배송/환불 -->
        <div class="info-card">
            <h3 class="info-card-title"><i class="fas fa-user"></i> 기본 정보</h3>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0 28px;">
                <div class="info-item"><label>이름</label><div>${app.name || '-'}</div></div>
                <div class="info-item"><label>전화번호</label><div>${app.phone || '-'}</div></div>
                <div class="info-item"><label>이메일</label><div>${app.email || '-'}</div></div>
                <div class="info-item"><label>직업</label><div>${app.occupation || '-'}</div></div>
                <div class="info-item"><label>신청일</label><div>${app.submitted_date ? new Date(app.submitted_date).toLocaleString('ko-KR') : '-'}</div></div>
                <div class="info-item"><label>현재 단계</label><div>STEP ${app.current_step || 1}</div></div>
            </div>
            <div class="info-item"><label>주소</label><div>${app.address || '-'}</div></div>
            <div class="info-item"><label>환불 계좌</label><div>${(app.bank_name || app.account_number || app.account_holder) ? `${app.bank_name || '-'} / ${app.account_number || '-'} / ${app.account_holder || '-'}` : (app.bank_account || '-')}</div></div>
        </div>

        <!-- 2. 현재 토플 점수 / 라이팅 샘플 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-chart-bar"></i> 현재 토플 점수</h3>
            ${app.has_toefl_score === 'yes' ? `
                <div class="info-item"><label>응시 여부</label><div style="color:#2563eb; font-weight:700;">있음 (${app.score_version === 'new' ? '개정후' : '개정전'})</div></div>
                <div class="score-grid">${currentScoreHTML}</div>
                ${app.score_history ? `<div class="info-item"><label>점수 상세</label><div>${app.score_history}</div></div>` : ''}
            ` : `
                <div class="info-item"><label>응시 여부</label><div style="color:#dc2626; font-weight:700;">없음</div></div>
                <div class="info-item info-item-stack">
                    <label>Q1: What are your hobbies or interests, and why do you enjoy them?</label>
                    <div>${app.writing_sample_1 || '-'}</div>
                </div>
                <div class="info-item info-item-stack">
                    <label>Q2: Describe a challenge you faced recently and how you dealt with it.</label>
                    <div>${app.writing_sample_2 || '-'}</div>
                </div>
            `}
        </div>

        <!-- 3. 학습 현황 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-book-reader"></i> 학습 현황</h3>
            <div class="info-item"><label>현재 공부 방법</label><div>${app.current_study_method || '-'}</div></div>
            <div class="info-item"><label>하루 공부시간</label><div>${app.daily_study_time || '-'}</div></div>
        </div>

        <!-- 4. 목표 점수 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-bullseye"></i> 목표 점수 ${!app.no_target_score && (app.target_version === 'new' || app.target_cutoff_new || app.target_reading_new) ? '(일반 토플)' : !app.no_target_score && (app.target_cutoff_old || app.target_reading_old) ? '(호주 토플)' : ''}</h3>
            <div class="score-grid">${targetScoreHTML}</div>
            ${app.target_note ? `<div class="info-item"><label>희망점수 설명</label><div>${app.target_note}</div></div>` : ''}
        </div>

        <!-- 5. 마감 기한 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-calendar-alt"></i> 마감 기한</h3>
            <div class="info-item"><label>응시 가능일</label><div>${app.submission_deadline || '-'}</div></div>
            <div class="info-item"><label>희망 완료일</label><div>${app.preferred_completion || '-'}</div></div>
        </div>

        <!-- 6. 토플 필요 이유 (있을 때만 표시 - 과거 신청자용) -->
        ${app.toefl_reason ? `
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-question-circle"></i> 토플이 필요한 이유</h3>
            <div class="info-item"><label>목적</label><div>${app.toefl_reason}</div></div>
            ${app.is_au_nz_direct_submit === 'yes' ? `
            <div class="info-item"><label>호주/NZ 제출</label><div><span style="display:inline-flex; align-items:center; gap:5px; padding:3px 10px; background:#fef3c7; color:#92400e; border-radius:5px; font-size:12px; font-weight:600;">AU/NZ 호주/뉴질랜드 기관 직접 제출</span></div></div>
            ` : ''}
            ${app.toefl_reason_detail ? `<div class="info-item"><label>상세 설명</label><div>${app.toefl_reason_detail}</div></div>` : ''}
        </div>
        ` : ''}

        <!-- 7. 블로그 인상 깊은 내용 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-blog"></i> 기억에 남는 블로그 글</h3>
            <div class="info-item"><div style="grid-column:1 / -1;">${app.memorable_blog_content || '-'}</div></div>
        </div>

        <!-- 8. 프로그램 & 일정 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-clipboard"></i> 프로그램 및 일정</h3>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0 28px;">
                <div class="info-item"><label>희망 프로그램</label><div>${app.preferred_program || '-'}</div></div>
                <div class="info-item"><label>스라첨삭 신청</label><div style="color: ${app.preferred_correction === '신청희망' || app.preferred_correction === '신청' ? '#2563eb' : '#64748b'}; font-weight:600;">${app.preferred_correction === '신청희망' ? '신청희망' : app.preferred_correction === '신청' ? '신청희망' : app.preferred_correction || '미선택'}</div></div>
                <div class="info-item"><label>희망 시작일</label><div>${app.preferred_start_date || '-'}</div></div>
            </div>
            ${app.give_up_plan ? `<div class="info-item"><label>포기/조절할 것</label><div>${app.give_up_plan}</div></div>` : ''}
            ${app.tell_plan ? `<div class="info-item"><label>알릴 사람</label><div>${app.tell_plan}</div></div>` : ''}
            ${app.program_note ? `<div class="info-item"><label>노트북 보유</label><div>${app.program_note}</div></div>` : ''}
        </div>

        <!-- 9. 유입 경로 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-route"></i> 유입 경로</h3>
            <div class="info-item"><div style="grid-column:1 / -1;">${referralParts.length > 0 ? referralParts.join(' / ') : '-'}</div></div>
        </div>

        <!-- 10. 추가 전달 사항 -->
        <div class="info-card" style="margin-top: 16px;">
            <h3 class="info-card-title"><i class="fas fa-comment-dots"></i> 추가 전달 사항</h3>
            <div class="info-item"><div style="grid-column:1 / -1;">${app.additional_notes || '-'}</div></div>
        </div>

        <!-- 수강 상태 관리 (세팅 완료된 학생만 표시) -->
        ${renderAppStatusSection(app)}
    `;
}

// ===== 개별분석 탭 =====
function loadModalAnalysisTab(app) {
    const container = document.getElementById('modalTabAnalysis');
    const hasAnalysis = app.analysis_status && app.analysis_content;

    // AI 자동 분석 감지: analysis_content는 있지만 analysis_status가 없는 경우
    const hasAIAnalysis = !app.analysis_status && !!app.analysis_content;

    // 미발송 수정본(임시 보관) 존재 여부: 정식 컬럼은 비어있고 pending 컬럼에 내용이 있음.
    // 예약을 걸어둔 경우 + 예약을 취소했지만 수정본은 보존된 경우를 모두 포함한다.
    const hasPendingDraft = !hasAnalysis
        && !!app.analysis_status_pending
        && !!app.analysis_content_pending;

    // 예약 발송 대기 중 여부 = 미발송 수정본이 있고, 예약 시각이 설정되어 있는 상태.
    const isScheduled = hasPendingDraft && !!app.analysis_alimtalk_scheduled_at;

    // 읽기 전용/수정 모드 설정
    //  - 저장 완료(공개됨)된 분석: 기본 읽기 전용 (수정 버튼 클릭 시 활성화)
    //  - 예약 대기 중: 항상 수정 가능
    //  - 그 외 (최초 저장 전): 항상 수정 가능
    const readOnly = hasAnalysis ? 'disabled' : '';
    const pointerEvents = hasAnalysis ? 'pointer-events: none; opacity: 0.7;' : '';
    const cursorStyle = hasAnalysis ? '' : 'cursor: pointer;';

    // 폼 prefill 시 사용할 값 (미발송 수정본이 있으면 pending 데이터에서 가져옴.
    // 예약을 취소해도 수정본은 보존되므로 예약 여부와 무관하게 hasPendingDraft 기준으로 채운다.)
    const pendingPayload = hasPendingDraft ? (app.analysis_pending_payload || {}) : {};
    const fillStatus  = hasPendingDraft ? app.analysis_status_pending  : app.analysis_status;
    const fillContent = hasPendingDraft ? app.analysis_content_pending : app.analysis_content;
    const fillProgram = hasPendingDraft ? (pendingPayload.assigned_program || '') : (app.assigned_program || '');
    const fillScheduleStart = hasPendingDraft ? (pendingPayload.schedule_start || '') : (app.schedule_start || '');
    const fillScheduleEnd   = hasPendingDraft ? (pendingPayload.schedule_end || '')   : (app.schedule_end || '');
    const fillCorrectionEnabled = hasPendingDraft
        ? (pendingPayload.correction_enabled === true)
        : !!app.correction_enabled;
    const fillCorrectionStartDate = hasPendingDraft ? (pendingPayload.correction_start_date || '') : (app.correction_start_date || '');
    // 자기주도(Self-Paced): 켜짐 여부 + 완료 종료일. 테스트룸이 self_paced/self_paced_end_date 컬럼을 읽어
    // 시작일~종료일 사이에 24세트를 자동 배분(압축+매일마감)한다. 종료일은 관리자가 직접 입력.
    const fillSelfPaced = hasPendingDraft
        ? (pendingPayload.self_paced === true)
        : !!app.self_paced;
    const fillSelfPacedEndDate = hasPendingDraft ? (pendingPayload.self_paced_end_date || '') : (app.self_paced_end_date || '');
    // 첨삭 종료일: 비어 있으면 4주 고정(기존 학생 무영향). 챌린지 자기주도 학생이고 챌린지 종료일이
    // 첨삭 시작일 기준 12일 이상이면 기본값으로 미리 채워 운영자가 확인만 하면 되게 한다(수정 가능, 저장 강제 아님).
    let fillCorrectionEndDate = hasPendingDraft ? (pendingPayload.correction_end_date || '') : (app.correction_end_date || '');
    if (!fillCorrectionEndDate && fillSelfPaced && fillSelfPacedEndDate && fillCorrectionStartDate) {
        const _spEnd = new Date(fillSelfPacedEndDate + 'T00:00:00');
        const _cStart = new Date(fillCorrectionStartDate + 'T00:00:00');
        const _days = Math.round((_spEnd - _cStart) / (24 * 60 * 60 * 1000)) + 1;
        if (_days >= 12) fillCorrectionEndDate = fillSelfPacedEndDate;
    }
    // 연장(13~24세션)은 개별분석 발행과 무관한 별도 즉시 액션 → 항상 실제 app 값 사용(pending 미사용)
    // 아직 연장 적용 전이면 시작일 칸을 '다가오는 일요일'로 미리 채워 운영자가 확인만 하면 되게 한다.
    // (원탭 처리와 동일 규칙. 다른 날짜가 필요하면 그대로 수정 가능.)
    const fillExtensionStartDate = app.extension_start_date || app._computedExtStart || _upcomingSundayStr();
    // 연장 종료일(자기주도형): 항상 실제 저장값만 사용. 비우면 4주 고정(자동 채움 없음).
    const fillExtensionEndDate = app.extension_end_date || '';
    // 이 학생의 '입금 대기' 연장 신청(있으면) — 연장 칸 위에 신청 정보 한 줄 표시용.
    // admin-applications.js가 목록 로드 시 채워둔 전역 맵을 참조(같은 페이지).
    const pendingExtReq = (typeof pendingExtensionByUser !== 'undefined' && app.user_id)
        ? pendingExtensionByUser[app.user_id]
        : null;
    let fillAdditionalDiscount = hasPendingDraft
        ? (pendingPayload.additional_discount || 0)
        : (app.additional_discount || 0);
    let fillDiscountReason = hasPendingDraft ? (pendingPayload.discount_reason || '') : (app.discount_reason || '');
    // 학생 유형·동의 기한: DB 공개 행 + 예약 대기 값을 합쳐 판정(공통 함수 studentType/agreeBaseHours).
    const typeSource = hasPendingDraft
        ? Object.assign({}, app, {
            is_incentive_applicant: ('is_incentive_applicant' in pendingPayload) ? pendingPayload.is_incentive_applicant : app.is_incentive_applicant,
            analysis_agree_window_hours: ('analysis_agree_window_hours' in pendingPayload) ? pendingPayload.analysis_agree_window_hours : app.analysis_agree_window_hours
        })
        : app;
    const isRestartStudent = typeof isRestartApp === 'function' && isRestartApp(app);
    const fillType = studentType(typeSource);                       // 'free' | 'enroll' | null
    const fillIsIncentive = fillType === 'free';
    const typeConfirmed = typeSource.is_incentive_applicant === true || typeSource.is_incentive_applicant === false;
    const typeAutoRecommended = !typeConfirmed && !isRestartStudent && app.auto_analysis_type === 'promotion';
    const hasStoredWindow = AGREE_WINDOW_CHOICES.includes(Number(typeSource.analysis_agree_window_hours));
    const typePublished = !!app.analysis_first_saved_at;            // 승인 공개 이력
    // 무료 분석 기간 칸의 처음 값: 저장 기간이 없고 처음 보내는 무료 분석이면 '기본값 없음'(K6), 아니면 저장 기간(없으면 옛 규칙).
    const freeWindowDefault = (!hasStoredWindow && !typePublished) ? null : agreeBaseHours(Object.assign({}, typeSource, { is_incentive_applicant: true }));
    const fillWindow = fillType === 'free' ? freeWindowDefault : (fillType === 'enroll' ? 24 : null);
    const incentiveLockReason = _incentiveLockReason(app, hasAnalysis);
    const fillReason = hasPendingDraft && ('analysis_recommend_reason' in pendingPayload)
        ? (pendingPayload.analysis_recommend_reason || '')
        : (app.analysis_recommend_reason || '');
    _promoToggleCtx = {
        hasAnalysis: !!hasAnalysis,
        published: typePublished,
        savedType: fillType,
        savedWindow: agreeBaseHours(typeSource),
        freeWindowDefault: freeWindowDefault,
        lockReason: incentiveLockReason,
        restart: isRestartStudent,
        auto: null
    };
    // 픽스데이 스위치: 열린 회차가 있거나 이 신청서에 회차가 저장돼 있을 때만 보인다(재시작은 안 보임).
    //  처음 값: 새 분석(분석 없음 + 예약 초안 없음)이고 열려 있으면 켜짐(K19), 그 밖에는 저장된 가격 구조(isFixdayPriced).
    const fxSource = hasPendingDraft
        ? Object.assign({}, app, {
            fixday_round_id: ('fixday_round_id' in pendingPayload) ? pendingPayload.fixday_round_id : app.fixday_round_id,
            correction_fee: ('correction_fee' in pendingPayload) ? pendingPayload.correction_fee : app.correction_fee
        })
        : app;
    const fxOpenRound = (typeof fixdayOpenRoundId === 'function') ? fixdayOpenRoundId(_fixdayStatus) : null;
    const fxSavedRound = fxSource.fixday_round_id || null;
    const fxNew = !hasAnalysis && !hasPendingDraft;
    const fxVisible = !isRestartStudent && !!(fxOpenRound || fxSavedRound);
    _fixdayCtx = {
        visible: fxVisible,
        on: fxVisible && !fxNew && typeof isFixdayPriced === 'function' && isFixdayPriced(fxSource),
        defaultOn: fxVisible && fxNew && !!fxOpenRound,
        roundId: fxSavedRound || fxOpenRound,
        lockReason: incentiveLockReason,
        prev: null
    };
    // 프로모션 승인 제안의 빈 추가 할인 칸에만 50,000원 / 사유 '금액 조정'을 미리 채운다.
    //  - 대상: 프로모션이며 할인 칸이 비어 있고(0/없음), 아직 승인 공개 전(신규·AI초안·예약 초안·조건부/거부에서 승인 전환).
    //  - 제외: 이미 승인 공개된 행(과거 금액 보존), 기존 양수 할인(수동 입력 보존), 일반 학생(무영향).
    //  - 입력칸 값이 미리보기(calculateModalPrice)·FormData·즉시/예약 저장의 단일 원천이므로 화면 금액 = 저장 금액.
    //    값을 "설정"하지 "가산"하지 않으므로 반복 저장/리셋에서 중복 차감이 없다.
    const promoNeedsDiscount = fillIsIncentive
        && !(fillAdditionalDiscount > 0)
        && (!hasAnalysis || fillStatus !== '승인');
    if (promoNeedsDiscount) {
        fillAdditionalDiscount = 50000;
        fillDiscountReason = '금액 조정';
    }
    // 입문서 스위치는 즉시 저장되는 칸이라 예약 정보에 키가 없다 → 실제 값만 본다.
    const fillBookAccess = !!app.book_access_enabled;

    // 예약 발송 대기 배너 (예약 중일 때만)
    const scheduledAtKstStr = isScheduled ? formatScheduledAtKst(app.analysis_alimtalk_scheduled_at) : '';
    const scheduledBanner = isScheduled ? `
        <div id="scheduledReleaseBanner" style="background: #fdf8ef; padding: 22px 24px; border-radius: 16px; margin-bottom: 20px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
            <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap;">
                <div style="display: flex; align-items: flex-start; gap: 14px; flex: 1; min-width: 320px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #fbecd2; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-clock" style="font-size: 16px; color: #b45309;"></i>
                    </div>
                    <div>
                        <div style="font-weight: 700; font-size: 15px; color: #1e293b; letter-spacing: -0.01em; margin-bottom: 5px;">예약 발송 대기 중</div>
                        <div style="font-size: 13px; color: #64748b; line-height: 1.7;">
                            <strong style="color: #1e293b;">${scheduledAtKstStr}</strong>에 학생에게 공개되며<br>알림톡(${fillIsIncentive ? '무료 분석 알림톡' : '수강 희망 알림톡'})이 발송됩니다.
                        </div>
                        <div style="font-size: 12px; color: #94a3b8; margin-top: 8px; line-height: 1.6;">
                            발송 전까지 분석 내용을 자유롭게 수정할 수 있습니다. 수정해도 예약 시각은 유지됩니다.
                        </div>
                    </div>
                </div>
                <div style="display: flex; gap: 8px; flex-shrink: 0;">
                    <button type="button" onclick="openChangeScheduleModal()"
                            style="padding: 9px 14px; background: #ffffff; color: #475569; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; white-space: nowrap; transition: 0.15s;"
                            onmouseover="this.style.background='#f8fafc';" onmouseout="this.style.background='#ffffff';">
                        <i class="fas fa-calendar-alt" style="font-size: 11px;"></i> 예약 시각 변경
                    </button>
                    <button type="button" onclick="cancelScheduledRelease()"
                            style="padding: 9px 14px; background: #fbeae6; color: #a53b22; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; white-space: nowrap; transition: 0.15s;"
                            onmouseover="this.style.background='#f6ded8';" onmouseout="this.style.background='#fbeae6';">
                        <i class="fas fa-times" style="font-size: 11px;"></i> 예약 취소
                    </button>
                </div>
            </div>
        </div>
    ` : '';

    // 예약 취소 후 수정본 보존 배너 (예약은 풀렸지만 미발송 수정본이 남아있는 상태)
    const preservedDraftBanner = (hasPendingDraft && !isScheduled) ? `
        <div style="background: #f0f8fa; padding: 22px 24px; border-radius: 16px; margin-bottom: 20px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
            <div style="display: flex; align-items: flex-start; gap: 14px;">
                <div style="width: 44px; height: 44px; border-radius: 12px; background: #d8eef2; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <i class="fas fa-save" style="font-size: 16px; color: #0e7490;"></i>
                </div>
                <div style="flex: 1;">
                    <div style="font-weight: 700; font-size: 15px; color: #1e293b; letter-spacing: -0.01em; margin-bottom: 5px;">작성하신 수정본이 보존되어 있습니다</div>
                    <div style="font-size: 13px; color: #64748b; line-height: 1.7;">
                        예약은 취소되었지만 수정 내용은 그대로 남아있습니다 (학생에게는 아직 공개되지 않았습니다).<br>
                        검토 후 <strong style="color: #1e293b;">[즉시발송]</strong> 또는 <strong style="color: #1e293b;">[예약발송]</strong>을 선택해주세요.
                    </div>
                </div>
            </div>
        </div>
    ` : '';

    // AI 자동 분석 표시 (미발송 수정본이 보존된 상태에서는 표시하지 않음)
    // 큰 배너 대신, 정작 AI가 쓴 글이 있는 "5. 분석 내용" 라벨 옆에 칩으로 붙인다.
    const aiAnalysisChip = (hasAIAnalysis && !hasPendingDraft) ? `
        <span style="display: inline-flex; align-items: center; gap: 5px; margin-left: 8px; padding: 4px 10px; border-radius: 999px;
                     background: #ede9f5; color: #5b21b6; font-size: 11px; font-weight: 600; vertical-align: middle; letter-spacing: -0.01em;">
            <i class="fas fa-robot" style="font-size: 9px;"></i> AI 초안 · 검토 필요
        </span>
    ` : '';

    // (옛 'AI 판단' 배지는 0번 질문 아래 '자동 추천' 표시로 옮겼다. 확신도 배지는 계속 숨김)
    const aiHiddenBadges = (hasAIAnalysis && !hasPendingDraft) ? `
        <div style="display: none; gap: 8px; margin-top: 10px; flex-wrap: wrap;">
            ${app.auto_analysis_type ? `
            <div style="display: inline-flex; align-items: center; gap: 6px; background: #ffffff; padding: 6px 12px; border-radius: 999px; font-size: 12px; color: #5b21b6; font-weight: 600;">
                <i class="fas fa-tag" style="font-size: 10px;"></i> AI 판단: ${app.auto_analysis_type === 'promotion' ? '프로모션 학생' : '일반 학생'}
            </div>` : ''}
            ${app.applicant_type_score !== null && app.applicant_type_score !== undefined ? `
            <div style="display: inline-flex; align-items: center; gap: 6px; background: #ffffff; padding: 6px 12px; border-radius: 999px; font-size: 12px; color: #5b21b6; font-weight: 600;">
                <i class="fas fa-chart-bar" style="font-size: 10px;"></i> AI 확신도: ${app.applicant_type_score}점
            </div>` : ''}
        </div>
    ` : '';

    // 동의 기한 리셋 스트립: 개별분석 '승인' 발송 + 학생 미동의일 때만 노출.
    const canResetDeadline = app.analysis_status === '승인' && !!app.analysis_content && !app.student_agreed_at;
    let deadlineResetStrip = '';
    if (canResetDeadline) {
        const _dlMs = agreeDeadline(app);
        const _dlStr = isNaN(_dlMs) ? '-' : _formatKstShort(_dlMs);
        const _expired = !isNaN(_dlMs) && _dlMs <= Date.now();
        deadlineResetStrip = `
        <div style="background:#fff7ed; border:1px solid #fed7aa; border-radius:14px; padding:14px 18px; margin-bottom:20px; display:flex; align-items:center; justify-content:space-between; gap:14px; flex-wrap:wrap;">
            <div style="display:flex; align-items:center; gap:12px;">
                <div style="width:38px; height:38px; border-radius:10px; background:#ffedd5; display:flex; align-items:center; justify-content:center; flex-shrink:0;">
                    <i class="fas fa-hourglass-half" style="font-size:14px; color:#c2410c;"></i>
                </div>
                <div>
                    <div style="font-weight:600; font-size:14px; color:#1e293b;">학생 동의 대기 중${_expired ? ' · <span style="color:#dc2626;">기한 만료됨</span>' : ''}</div>
                    <div style="font-size:12px; color:#9a6a4a; margin-top:2px;">현재 마감 <strong>${_dlStr}</strong> · 지금부터 24시간 · 시작일이 가까우면 다음 일요일로</div>
                </div>
            </div>
            <button type="button" onclick="reopenAnalysisDeadline()"
                    style="padding:9px 16px; background:#ea580c; color:#fff; border:none; border-radius:9px; font-size:13px; font-weight:700; cursor:pointer; font-family:inherit; white-space:nowrap;"
                    onmouseover="this.style.background='#c2410c';" onmouseout="this.style.background='#ea580c';">
                <i class="fas fa-redo" style="font-size:11px;"></i> 기한 다시 열기
            </button>
        </div>`;
    }

    let html = `
        ${buildSummaryCard(app, true)}
        ${scheduledBanner}
        ${preservedDraftBanner}
        ${deadlineResetStrip}
        <!-- 입문서 제공 토글 (form 밖, 즉시 저장) -->
        <div class="form-group" style="background: #ffffff; padding: 18px 20px; border-radius: 14px; margin-bottom: 20px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
            <div style="display: flex; align-items: center; justify-content: space-between;">
                <div style="display: flex; align-items: center; gap: 12px;">
                    <div style="width: 38px; height: 38px; border-radius: 10px; background: #e2eef5; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-book-open" style="font-size: 14px; color: #0369a1;"></i>
                    </div>
                    <div>
                        <div style="font-weight: 600; font-size: 14px; color: #1e293b;">입문서 제공</div>
                        <div style="font-size: 12px; color: #94a3b8; margin-top: 2px;">ON 시 학생 대시보드에 입문서 열람 카드 표시</div>
                    </div>
                </div>
                <label style="position: relative; display: inline-block; width: 48px; height: 26px; cursor: pointer;">
                    <input type="checkbox" id="bookAccessToggle"
                           ${fillBookAccess ? 'checked' : ''}
                           style="opacity: 0; width: 0; height: 0;">
                    <span style="position: absolute; top: 0; left: 0; right: 0; bottom: 0; background: ${fillBookAccess ? '#38bdf8' : '#cbd5e1'}; border-radius: 26px; transition: 0.3s;"></span>
                    <span style="position: absolute; top: 3px; left: ${fillBookAccess ? '25px' : '3px'}; width: 20px; height: 20px; background: white; border-radius: 50%; transition: 0.3s; box-shadow: 0 1px 3px rgba(0,0,0,0.2);"></span>
                </label>
            </div>
        </div>

        <!-- 수강 관리(일시정지·환불·중도포기) — 탭 맨 위, 폼 밖(즉시 적용 동작). 2026-10-12 -->
        <div id="pauseBlockWrap_challenge">${renderPauseBlockCard(app, 'challenge')}</div>
        <div id="pauseBlockWrap_correction"></div>

        <form id="modalAnalysisForm" onsubmit="saveModalAnalysis(event)">
            <!-- 0. 학생 유형 · 동의 기한 (2026-11-26). 결과 선택 칸과 클래스·컨테이너·name을 나눠 결과 선택 코드가 건드리지 않게 한다 -->
            <div class="form-group" id="typeOptionsBox" style="background: #ffffff; padding: 18px 20px; border-radius: 14px; margin-bottom: 12px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <label class="form-label" style="margin-bottom: 10px;">0. 이 학생은 어떻게 신청했나요? <span class="required">*</span></label>
                ${isRestartStudent ? `
                <div id="typeOptionsContainer" style="padding: 12px 14px; border-radius: 12px; background: #f6f4fb; font-size: 14px; font-weight: 700; color: #4c1d95;">수강 희망 (다시 신청)</div>
                ` : `
                <div id="typeOptionsContainer" style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; background: #f4f2f8; padding: 6px; border-radius: 16px;">
                    <label style="cursor: pointer; display: block;">
                        <input type="radio" name="student_type" value="free" ${fillType === 'free' ? 'checked' : ''} ${readOnly} style="display: none;" onchange="_onStudentTypeChange()">
                        <div class="type-option" data-value="free" style="padding: 16px 12px; border-radius: 14px; text-align: center; background: #ffffff; transition: 0.15s;">
                            <i class="fas fa-gift" style="font-size: 20px; color: #a99bc6; margin-bottom: 6px;"></i>
                            <div class="type-option-title" style="font-weight: 700; font-size: 14px; color: #475569;">무료 분석으로 신청</div>
                            <div style="font-size: 11px; color: #94a3b8; margin-top: 3px;">프로모션 · 무료 분석 화면 · 5만 원 할인</div>
                        </div>
                    </label>
                    <label style="cursor: pointer; display: block;">
                        <input type="radio" name="student_type" value="enroll" ${fillType === 'enroll' ? 'checked' : ''} ${readOnly} style="display: none;" onchange="_onStudentTypeChange()">
                        <div class="type-option" data-value="enroll" style="padding: 16px 12px; border-radius: 14px; text-align: center; background: #ffffff; transition: 0.15s;">
                            <i class="fas fa-graduation-cap" style="font-size: 20px; color: #a99bc6; margin-bottom: 6px;"></i>
                            <div class="type-option-title" style="font-weight: 700; font-size: 14px; color: #475569;">수강 희망으로 신청</div>
                            <div style="font-size: 11px; color: #94a3b8; margin-top: 3px;">일반 · 지금 화면 · 할인 없음</div>
                        </div>
                    </label>
                </div>
                ${typeAutoRecommended ? `<div style="display: inline-flex; align-items: center; gap: 6px; margin-top: 10px; background: #ede9f5; padding: 5px 11px; border-radius: 999px; font-size: 12px; color: #5b21b6; font-weight: 600;"><i class="fas fa-tag" style="font-size: 10px;"></i> 자동 추천: 무료 분석 (후속메일 받은 학생)</div>` : ''}
                `}
                ${incentiveLockReason ? `<div style="font-size: 12px; color: #a53b22; margin-top: 8px; font-weight: 600;">${incentiveLockReason}</div>` : ''}

                <div id="windowOptionsWrap" style="margin-top: 16px;">
                    <label class="form-label" style="margin-bottom: 10px;">동의 기한 <span class="required">*</span></label>
                    <div id="windowOptionsContainer" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; background: #f4f2f8; padding: 6px; border-radius: 14px;">
                    <label style="cursor: pointer; display: block;">
                        <input type="radio" name="agree_window" value="24" ${Number(fillWindow) === 24 ? 'checked' : ''} ${readOnly} style="display: none;" onchange="_applyTypeWindowState()">
                        <div class="window-option" data-value="24" style="padding: 12px 10px; border-radius: 12px; text-align: center; background: #ffffff; transition: 0.15s;">
                            <i class="fas fa-clock" style="font-size: 14px; color: #a99bc6; margin-bottom: 4px;"></i>
                            <div class="window-option-title" style="font-weight: 700; font-size: 14px; color: #475569;">24시간</div>
                            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">1일</div>
                        </div>
                    </label>
                    <label style="cursor: pointer; display: block;">
                        <input type="radio" name="agree_window" value="72" ${Number(fillWindow) === 72 ? 'checked' : ''} ${readOnly} style="display: none;" onchange="_applyTypeWindowState()">
                        <div class="window-option" data-value="72" style="padding: 12px 10px; border-radius: 12px; text-align: center; background: #ffffff; transition: 0.15s;">
                            <i class="fas fa-clock" style="font-size: 14px; color: #a99bc6; margin-bottom: 4px;"></i>
                            <div class="window-option-title" style="font-weight: 700; font-size: 14px; color: #475569;">72시간</div>
                            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">3일</div>
                        </div>
                    </label>
                    <label style="cursor: pointer; display: block;">
                        <input type="radio" name="agree_window" value="120" ${Number(fillWindow) === 120 ? 'checked' : ''} ${readOnly} style="display: none;" onchange="_applyTypeWindowState()">
                        <div class="window-option" data-value="120" style="padding: 12px 10px; border-radius: 12px; text-align: center; background: #ffffff; transition: 0.15s;">
                            <i class="fas fa-clock" style="font-size: 14px; color: #a99bc6; margin-bottom: 4px;"></i>
                            <div class="window-option-title" style="font-weight: 700; font-size: 14px; color: #475569;">120시간</div>
                            <div style="font-size: 11px; color: #94a3b8; margin-top: 2px;">5일</div>
                        </div>
                    </label>
                    </div>
                    <div style="font-size: 12px; color: #94a3b8; margin-top: 8px;">학생이 분석을 받은 뒤 수강에 동의할 수 있는 시간이에요.</div>
                    <div id="agreeStartWarn" style="display: none; margin-top: 8px; padding: 8px 12px; border-radius: 10px; background: #fbecd2; color: #b45309; font-size: 12px; font-weight: 600; line-height: 1.6;"></div>
                </div>
                <div id="incentiveChangeHint" style="display: none; margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: #fbecd2; color: #b45309; font-size: 12px; font-weight: 600; line-height: 1.6;"></div>
            </div>
            <div id="typeMissingNote" style="display: none; margin-bottom: 20px; padding: 10px 14px; border-radius: 10px; background: #fdf6e3; color: #92400e; font-size: 13px; font-weight: 600;"><i class="fas fa-lock" style="margin-right: 6px;"></i><span class="txt"></span></div>

            <div id="typeLockArea">
            <!-- 1. 결과 선택 -->
            <div class="form-group">
                <label class="form-label">1. 결과 선택 <span class="required">*</span></label>
                <div id="statusOptionsContainer" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; ${pointerEvents}">
                    <label style="${cursorStyle}">
                        <input type="radio" name="analysis_status" value="승인" ${fillStatus === '승인' ? 'checked' : ''} required ${readOnly} style="display: none;">
                        <div class="status-option status-option-approval" data-value="승인" style="padding: 20px; border: none; border-radius: 14px; text-align: center; background: ${fillStatus === '승인' ? '#e4f3e9' : '#ffffff'}; transition: 0.15s;">
                            <i class="fas fa-check-circle" style="font-size: 26px; color: ${fillStatus === '승인' ? '#2f855a' : '#cbd5e1'}; margin-bottom: 8px; transition: 0.15s;"></i>
                            <div style="font-weight: 600; font-size: 15px; color: ${fillStatus === '승인' ? '#1e293b' : '#94a3b8'};">승인</div>
                        </div>
                    </label>
                    <label style="${cursorStyle}">
                        <input type="radio" name="analysis_status" value="조건부승인" ${fillStatus === '조건부승인' ? 'checked' : ''} ${readOnly} style="display: none;">
                        <div class="status-option status-option-conditional" data-value="조건부승인" style="padding: 20px; border: none; border-radius: 14px; text-align: center; background: ${fillStatus === '조건부승인' ? '#fbecd2' : '#ffffff'}; transition: 0.15s;">
                            <i class="fas fa-exclamation-triangle" style="font-size: 26px; color: ${fillStatus === '조건부승인' ? '#b45309' : '#cbd5e1'}; margin-bottom: 8px; transition: 0.15s;"></i>
                            <div style="font-weight: 600; font-size: 15px; color: ${fillStatus === '조건부승인' ? '#1e293b' : '#94a3b8'};">조건부승인</div>
                        </div>
                    </label>
                    <label style="${cursorStyle}">
                        <input type="radio" name="analysis_status" value="거부" ${fillStatus === '거부' ? 'checked' : ''} ${readOnly} style="display: none;">
                        <div class="status-option status-option-reject" data-value="거부" style="padding: 20px; border: none; border-radius: 14px; text-align: center; background: ${fillStatus === '거부' ? '#fbeae6' : '#ffffff'}; transition: 0.15s;">
                            <i class="fas fa-times-circle" style="font-size: 26px; color: ${fillStatus === '거부' ? '#a53b22' : '#cbd5e1'}; margin-bottom: 8px; transition: 0.15s;"></i>
                            <div style="font-weight: 600; font-size: 15px; color: ${fillStatus === '거부' ? '#1e293b' : '#94a3b8'};">거부</div>
                        </div>
                    </label>
                </div>
            </div>
            
            <!-- 2. 프로그램 & 일정 (학습 방식 → 프로그램 → 시작일·종료일 한 흐름) -->
            <div class="form-group" id="formGroup-program">
                <label class="form-label">2. 프로그램 &amp; 일정</label>

                <!-- 저장용 hidden: 자기주도 여부 / 기간·트랙(문자열 재조립 소스) -->
                <input type="hidden" name="self_paced" id="self_paced" value="${fillSelfPaced ? 'true' : 'false'}">
                <input type="hidden" name="program_duration" id="program_duration" value="${fillProgram.includes('Fast') ? 'fast' : fillProgram.includes('Standard') ? 'standard' : ''}">
                <input type="hidden" name="program_track" id="program_track" value="${fillProgram.includes('Australia') ? 'australia' : 'regular'}">

                <!-- 회색 본문 위에 뜨는 흰 카드. 세그먼트·입력칸이 배경에 묻히지 않게 한다 -->
                <div style="background: #ffffff; border-radius: 14px; padding: 20px 22px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">

                <!-- 학습 방식 세그먼트 (정규 과정 / 자기주도) -->
                <div id="modeSegmentWrap" style="${pointerEvents}">
                    <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">학습 방식</label>
                    <div style="display: flex; gap: 4px; background: #eef1f5; border-radius: 10px; padding: 4px; max-width: 340px;">
                        <button type="button" id="seg_mode_regular" onclick="setLearningMode('regular')" style="flex: 1; padding: 9px 12px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; transition: 0.15s; font-family: inherit; ${!fillSelfPaced ? 'background:#ffffff; color:#4c1d95; font-weight:700; box-shadow:0 1px 3px rgba(25,28,29,0.12);' : 'background:transparent; color:#64748b; font-weight:500;'}">정규 과정</button>
                        <button type="button" id="seg_mode_selfpaced" onclick="setLearningMode('selfpaced')" style="flex: 1; padding: 9px 12px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; transition: 0.15s; font-family: inherit; ${fillSelfPaced ? 'background:#ffffff; color:#4c1d95; font-weight:700; box-shadow:0 1px 3px rgba(25,28,29,0.12);' : 'background:transparent; color:#64748b; font-weight:500;'}">자기주도</button>
                    </div>
                </div>

                <!-- 정규 프로그램 타입 (기간·트랙) — 자기주도면 숨김 -->
                <div id="regularProgramType" style="${fillSelfPaced ? 'display: none;' : ''} margin-top: 16px; ${pointerEvents}">
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
                        <div>
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">기간 <span class="required">*</span></label>
                            <div style="display: flex; gap: 4px; background: #eef1f5; border-radius: 10px; padding: 4px;">
                                <button type="button" id="seg_duration_fast" onclick="setProgramSegment('duration','fast')" style="flex: 1; padding: 9px 12px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; transition: 0.15s; font-family: inherit; ${fillProgram.includes('Fast') ? 'background:#ffffff; color:#4c1d95; font-weight:700; box-shadow:0 1px 3px rgba(25,28,29,0.12);' : 'background:transparent; color:#64748b; font-weight:500;'}">Fast · 4주</button>
                                <button type="button" id="seg_duration_standard" onclick="setProgramSegment('duration','standard')" style="flex: 1; padding: 9px 12px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; transition: 0.15s; font-family: inherit; ${fillProgram.includes('Standard') ? 'background:#ffffff; color:#4c1d95; font-weight:700; box-shadow:0 1px 3px rgba(25,28,29,0.12);' : 'background:transparent; color:#64748b; font-weight:500;'}">Standard · 8주</button>
                            </div>
                        </div>
                        <div>
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">트랙</label>
                            <div style="display: flex; gap: 4px; background: #eef1f5; border-radius: 10px; padding: 4px;">
                                <button type="button" id="seg_track_regular" onclick="setProgramSegment('track','regular')" style="flex: 1; padding: 9px 12px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; transition: 0.15s; font-family: inherit; ${!fillProgram.includes('Australia') ? 'background:#ffffff; color:#4c1d95; font-weight:700; box-shadow:0 1px 3px rgba(25,28,29,0.12);' : 'background:transparent; color:#64748b; font-weight:500;'}">일반</button>
                                <button type="button" id="seg_track_australia" onclick="setProgramSegment('track','australia')" style="flex: 1; padding: 9px 12px; border: none; border-radius: 8px; cursor: pointer; font-size: 13px; transition: 0.15s; font-family: inherit; ${fillProgram.includes('Australia') ? 'background:#ffffff; color:#4c1d95; font-weight:700; box-shadow:0 1px 3px rgba(25,28,29,0.12);' : 'background:transparent; color:#64748b; font-weight:500;'}">호주</button>
                            </div>
                        </div>
                    </div>
                    <div style="font-size: 12px; color: #64748b; margin-top: 8px;">
                        학생 희망: <strong>${app.preferred_program || '-'}</strong>
                    </div>
                </div>

                <!-- 자기주도 학습 카드 — 자기주도면 표시. 내부적으로는 Fast·일반으로 저장 -->
                <div id="selfPacedCard" style="${fillSelfPaced ? '' : 'display: none;'} margin-top: 16px; background: #ecfeff; border-radius: 12px; padding: 14px 16px;">
                    <div style="font-weight: 600; font-size: 14px; color: #0e7490;">자기주도 학습 <span style="font-size: 12px; font-weight: 500;">· 24세트</span></div>
                    <div style="font-size: 12px; color: #155e75; margin-top: 4px; line-height: 1.5;">시작일~완료 종료일 사이에 24세트가 자동 배분됩니다. 매일 마감·시작 요일 제약 없음.</div>
                </div>

                <!-- 일정: 시작일 + 종료일(모드별) -->
                <div style="margin-top: 20px;">
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
                        <div>
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">시작일 <span id="scheduleStartWeekdayHint" style="color:#94a3b8; font-size:11px;">${fillSelfPaced ? '(요일 제약 없음)' : '(일요일만)'}</span> <span class="required">*</span></label>
                            <input type="date" name="schedule_start" id="schedule_start"
                                   value="${fillScheduleStart}"
                                   required
                                   ${readOnly}
                                   style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                        </div>
                        <!-- 정규: 자동계산 종료일 -->
                        <div id="scheduleEndWrapper" style="${fillSelfPaced ? 'display: none;' : ''}">
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">종료일 (자동계산)</label>
                            <input type="date" name="schedule_end" id="schedule_end"
                                   value="${fillScheduleEnd}"
                                   readonly
                                   style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; color: #94a3b8; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                        </div>
                        <!-- 자기주도: 완료 종료일(수동) — input 자체 disabled(${readOnly})로 잠금 처리 -->
                        <div id="selfPacedEndWrapper" style="${fillSelfPaced ? '' : 'display: none;'}">
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">완료 종료일 <span style="color:#0e7490; font-size:11px;">(24세트 배분 마지막 날)</span></label>
                            <input type="date" name="self_paced_end_date" id="self_paced_end_date"
                                   value="${fillSelfPacedEndDate}"
                                   ${readOnly}
                                   style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                        </div>
                    </div>
                    <div style="font-size: 12px; color: #64748b; margin-top: 6px;">
                        학생이 희망한 챌린지 시작일: <strong>${app.preferred_start_date || '미입력'}</strong>
                    </div>
                </div>

                </div><!-- /흰 카드 -->

            </div>

            <!-- 3. 추가 옵션 (스라첨삭) -->
            <div class="form-group" id="formGroup-options">
                <label class="form-label">3. 추가 옵션</label>
                <div id="optionToggles" style="background: #ffffff; border-radius: 14px; padding: 4px 18px; ${pointerEvents}; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                    <!-- 스라첨삭 -->
                    <div style="display: flex; align-items: center; justify-content: space-between; padding: 12px 0; gap: 12px;">
                        <div>
                            <div style="font-weight: 600; font-size: 14px; color: #1e293b;">스라첨삭 <span id="correctionOptionPrice" style="font-size: 12px; color: #3b82f6; font-weight: 500;">+200,000원</span></div>
                            <div style="font-size: 12px; color: #64748b; margin-top: 2px;">학생 희망: <strong>${app.preferred_correction === '신청희망' ? '신청희망' : app.preferred_correction === '신청' ? '신청희망' : app.preferred_correction === '미신청' ? '미신청' : '미선택'}</strong></div>
                        </div>
                        <input type="hidden" name="correction_enabled" id="correction_enabled" value="${fillCorrectionEnabled ? 'true' : 'false'}">
                        <label onclick="toggleOptionSwitch('correction_enabled')" style="position: relative; display: inline-block; width: 48px; height: 26px; cursor: pointer; flex-shrink: 0;">
                            <span id="correction_enabled_track" style="position: absolute; inset: 0; background: ${fillCorrectionEnabled ? '#3b82f6' : '#cbd5e1'}; border-radius: 26px; transition: 0.3s;"></span>
                            <span id="correction_enabled_knob" style="position: absolute; top: 3px; left: ${fillCorrectionEnabled ? '25px' : '3px'}; width: 20px; height: 20px; background: white; border-radius: 50%; transition: 0.3s; box-shadow: 0 1px 3px rgba(0,0,0,0.2);"></span>
                        </label>
                    </div>
                    <!-- 재시작(수강 2) 첨삭 선택: 새로(+20만) / 다시(0원, 수강 1 첨삭 기록 보관 이동). 첨삭 스위치가 켜질 때만 보임 -->
                    ${(typeof isRestartApp === 'function' && isRestartApp(app)) ? `
                    <div id="correctionModeWrap" style="padding: 0 0 12px; ${fillCorrectionEnabled ? '' : 'display: none;'}">
                        <input type="hidden" name="correction_mode" id="correction_mode" value="${app.correction_mode === 'again' ? 'again' : 'new'}">
                        <div style="display:flex; gap:4px; background:#eef1f5; border-radius:10px; padding:4px; max-width:420px; ${pointerEvents}">
                            <button type="button" id="seg_corrmode_new" onclick="setCorrectionMode('new')" style="flex:1; padding:9px 12px; border:none; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600; background:${app.correction_mode === 'again' ? 'transparent' : '#fff'}; color:${app.correction_mode === 'again' ? '#64748b' : '#1e293b'}; box-shadow:${app.correction_mode === 'again' ? 'none' : '0 1px 3px rgba(0,0,0,0.08)'};">새로 <span style="font-size:11px; color:#3b82f6;">+200,000원</span></button>
                            <button type="button" id="seg_corrmode_again" onclick="setCorrectionMode('again')" style="flex:1; padding:9px 12px; border:none; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600; background:${app.correction_mode === 'again' ? '#fff' : 'transparent'}; color:${app.correction_mode === 'again' ? '#1e293b' : '#64748b'}; box-shadow:${app.correction_mode === 'again' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'};">다시 <span style="font-size:11px; color:#15803d;">0원</span></button>
                        </div>
                        <div id="restartCorrSummary" style="font-size:12px; color:#64748b; margin-top:8px; line-height:1.6;">수강 1 첨삭 현황 불러오는 중…</div>
                    </div>` : ''}
                    <!-- 첨삭 시작일 (아코디언) -->
                    <div id="correctionStartDateWrapper" style="padding: 0 0 12px; ${fillCorrectionEnabled ? '' : 'display: none;'}">
                        <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">첨삭 시작일 (일요일 권장) <span style="color:#3b82f6; font-size:11px;">(D-1부터 자동 활성화)</span></label>
                        <input type="date" name="correction_start_date" id="correction_start_date"
                               value="${fillCorrectionStartDate}"
                               ${readOnly}
                               style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                        <label style="font-size: 13px; color: #64748b; display: block; margin: 10px 0 6px;">첨삭 종료일 <span style="color:#3b82f6;font-size:11px;">(비우면 4주 고정 · 최소 12일)</span></label>
                        <input type="date" name="correction_end_date" id="correction_end_date"
                               value="${fillCorrectionEndDate}"
                               ${readOnly}
                               style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                    </div>
                    <!-- 첨삭 연장 (13~24세션) — 개별분석 발행과 무관한 독립 액션. 발행 후(읽기전용)에도 동작 -->
                    <div id="correctionExtensionWrapper" style="padding: 0 0 12px; ${fillCorrectionEnabled ? '' : 'display: none;'}">
                        ${pendingExtReq ? `
                        <div style="background:#ede9fe; border-radius:8px; padding:10px 12px; margin-bottom:10px; font-size:12px; color:#5b21b6; line-height:1.5;">
                            <i class="fas fa-hourglass-half" style="margin-right:6px;"></i>${_fmtReqTime(pendingExtReq.created_at)} 연장 신청 · ${pendingExtReq.agreed_at ? '동의 완료' : '동의 확인 필요'} · <strong>입금 대기</strong>
                            <div style="color:#7c3aed; margin-top:2px;">통장에서 입금(200,000원 · 학생 이름)을 확인한 뒤 아래 [연장 적용]을 누르세요.</div>
                        </div>` : ''}
                        <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">첨삭 연장 (13~24세션) <span style="color:#7c3aed; font-size:11px;">결제 확인 후 적용</span></label>
                        <div style="display: flex; gap: 8px; align-items: center;">
                            <input type="date" id="extension_start_date" value="${fillExtensionStartDate}"
                                   style="flex: 1; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                            <button type="button" id="applyExtensionBtn" onclick="applyCorrectionExtension()"
                                    style="padding: 10px 16px; background: #7c3aed; color: #fff; border: none; border-radius: 8px; font-weight: 600; cursor: pointer; white-space: nowrap;">연장 적용</button>
                        </div>
                        <label style="font-size: 13px; color: #64748b; display: block; margin: 10px 0 6px;">연장 종료일 <span style="color:#7c3aed;font-size:11px;">(비우면 4주 고정 · 최소 12일)</span></label>
                        <input type="date" id="extension_end_date" value="${fillExtensionEndDate}"
                               style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: 'Pretendard', -apple-system, sans-serif;">
                        <div style="font-size: 12px; color: #94a3b8; margin-top: 6px;">13~24세션 시작일을 넣고 [연장 적용]. 날짜를 비우고 적용하면 연장이 해제됩니다.</div>
                    </div>
                </div>
            </div>


            <!-- 4. 가격 정보 -->
            <div class="form-group" id="formGroup-price">
                <label class="form-label">4. 가격 정보</label>
                <div style="background: #ffffff; padding: 20px 22px; border-radius: 14px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                    ${_fixdayPriceBarHtml(_fixdayCtx)}
                    <table style="width: 100%; font-size: 14px; border-collapse: collapse;">
                        <tbody>
                        <tr id="priceRowBase" style="${(typeof isRestartApp === 'function' && isRestartApp(app)) ? 'display: none;' : ''}">
                            <td style="padding: 8px 0; color: #64748b; text-align: left;">정가</td>
                            <td style="padding: 8px 0; text-align: right; font-weight: 600;">1,000,000원</td>
                        </tr>
                        <tr id="priceRowExam" style="${(typeof isRestartApp === 'function' && isRestartApp(app)) ? 'display: none;' : ''}">
                            <td style="padding: 8px 0; color: #64748b; text-align: left;">시험료 지원</td>
                            <td style="padding: 8px 0; text-align: right; font-weight: 600; color: #22c55e;">-210,000원</td>
                        </tr>
                        <tr id="correctionPriceRow" style="${fillCorrectionEnabled ? '' : 'display: none;'}">
                            <td style="padding: 8px 0; color: #64748b; text-align: left;">스라첨삭</td>
                            <td style="padding: 8px 0; text-align: right; font-weight: 600; color: #3b82f6;">+200,000원</td>
                        </tr>
                        <tr id="priceRowDiscount" style="${(typeof isRestartApp === 'function' && isRestartApp(app)) ? 'display: none;' : ''}">
                            <td style="padding: 8px 0; color: #64748b; text-align: left;">
                                추가 할인 
                                <input type="number" name="additional_discount" id="additional_discount" 
                                       value="${fillAdditionalDiscount}" min="0" max="${790000 + (fillCorrectionEnabled ? 200000 : 0) + 100000}"
                                       ${readOnly}
                                       onchange="calculateModalPrice()"
                                       style="width: 120px; padding: 6px 10px; border: none; border-radius: 6px; background: #eef1f5; outline: none; font-family: inherit; margin-left: 8px;">원
                            </td>
                            <td style="padding: 8px 0; text-align: right; font-weight: 600; color: #ef4444;" id="displayAdditionalDiscount">-0원</td>
                        </tr>
                        ${(typeof isRestartApp === 'function' && isRestartApp(app)) ? `
                        <tr>
                            <td style="padding: 8px 0; color: #64748b; text-align: left;">재시작(수강 2) 수강료</td>
                            <td style="padding: 8px 0; text-align: right; font-weight: 600; color: #15803d;">0원 <span style="font-size:11px; color:#94a3b8; font-weight:500;">(지난 수강 인정 · 시험료 지원 유지 · 옛 보증금 소멸)</span></td>
                        </tr>` : ''}
                        <tr>
                            <td style="padding: 8px 0; color: #64748b; text-align: left;">보증금 (환불)</td>
                            <td style="padding: 8px 0; text-align: right; font-weight: 600;">+100,000원</td>
                        </tr>
                        <tr>
                            <td style="padding: 16px 12px 14px; font-weight: 700; color: #1e293b; text-align: left; background: #f4f6f9; border-radius: 10px 0 0 10px;">최종 금액</td>
                            <td style="padding: 16px 12px 14px; text-align: right; font-weight: 700; font-size: 20px; letter-spacing: -0.02em; color: #7c68a8; background: #f4f6f9; border-radius: 0 10px 10px 0;" id="displayFinalPrice">890,000원</td>
                        </tr>
                        </tbody>
                    </table>
                    <div id="discountReasonWrapper" style="margin-top: 12px; display: ${fillAdditionalDiscount && fillAdditionalDiscount > 0 ? 'block' : 'none'};">
                        <label style="font-size: 12px; color: #64748b; display: block; margin-bottom: 4px;">할인 사유</label>
                        <input type="text" name="discount_reason" value="${fillDiscountReason}"
                               ${readOnly}
                               placeholder="할인 사유 입력"
                               style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-family: inherit;">
                    </div>
                </div>
            </div>
            
            <!-- 5. 분석 내용 -->
            <div class="form-group">
                <label class="form-label">5. 분석 내용 <span class="required">*</span>${aiAnalysisChip}</label>
                ${aiHiddenBadges}
                <textarea name="analysis_content" id="analysis_content" rows="10" required
                          ${readOnly}
                          style="width: 100%; box-sizing: border-box; padding: 14px; border: none; border-radius: 12px; background: #ffffff; outline: none; font-family: inherit; line-height: 1.7;"
                          placeholder="학생에게 보여질 분석 내용을 작성하세요.

예시:
[현재 수준]
- Reading: 중급 / Listening: 초급
- 현재 총점: 65점

[목표 점수]
- 목표: 100점 / 기한: 2024년 6월

[추천 사항]
- Standard 프로그램 (8주) 권장
- Listening 집중 학습 필요

[학습 계획]
1주차: 기초 문법 다지기
2-4주차: Reading 실전 연습
5-8주차: Listening 강화 훈련">${fillContent || ''}</textarea>

                <!-- AI 피드백 재생성 -->
                <div id="regenWrap" style="display:${readOnly ? 'none' : 'block'}; margin-top:14px; background:#f6f4fb; border:1px solid #e5ddf2; border-radius:12px; padding:14px 16px;">
                    <div style="font-size:13px; font-weight:700; color:#4c1d95; margin-bottom:8px;">
                        <i class="fas fa-wand-magic-sparkles"></i> AI에게 피드백 주고 다시 제작
                    </div>
                    <textarea id="regenFeedback" rows="2" placeholder="예: 코스를 Fast로 바꿔줘 / 인사말을 더 짧게 / 첨삭 설득을 더 강하게"
                              style="width:100%; box-sizing:border-box; padding:10px 12px; border:none; border-radius:8px; background:#ffffff; outline:none; font-family:inherit; line-height:1.6; resize:vertical;"></textarea>
                    <div style="margin-top:8px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                        <button type="button" id="regenBtn" onclick="regenerateAnalysis()"
                                style="padding:9px 16px; background:#7c3aed; color:#fff; border:none; border-radius:8px; font-size:13px; font-weight:600; cursor:pointer; font-family:inherit;">
                            <i class="fas fa-rotate"></i> 피드백 반영해 다시 제작
                        </button>
                        <span style="font-size:11px; color:#8b7fa8;">완성까지 1~2분 걸려요. 완료되면 위 분석칸이 자동으로 바뀝니다.</span>
                    </div>
                </div>
            </div>
            
            <!-- 6. 추천 이유 (무료 분석만 보임, 필수 아님) -->
            <div class="form-group" id="formGroup-reason" style="${fillIsIncentive ? '' : 'display: none;'}">
                <label class="form-label">6. 추천 이유 <span style="font-size: 12px; color: #94a3b8; font-weight: 500;">(학생의 과정·비용 화면 맨 위에 보여요)</span></label>
                <textarea id="analysis_recommend_reason" rows="4" ${readOnly}
                          style="width: 100%; box-sizing: border-box; padding: 14px; border: none; border-radius: 12px; background: #ffffff; outline: none; font-family: inherit; line-height: 1.7;"
                          placeholder="비워 두면 학생 화면에 추천 이유 카드가 나오지 않아요.">${escapeHtml(fillReason)}</textarea>
            </div>
            </div><!-- /typeLockArea -->

            <!-- 하단 버튼 -->
            <div id="typeMissingBtnNote" style="display: none; margin-top: 28px; font-size: 12px; color: #a53b22; font-weight: 600; text-align: right;"><i class="fas fa-lock" style="margin-right: 5px;"></i><span class="txt"></span></div>
            <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 36px;">
                <div style="display: flex; gap: 8px;">
                    ${hasAnalysis ? `
                    <button type="button" class="btn-secondary" onclick="previewAnalysis('${app.id}')">
                        <i class="fas fa-eye"></i> 미리보기
                    </button>
                    <button type="button" class="btn-secondary" onclick="editAnalysis()" id="editAnalysisBtn">
                        <i class="fas fa-edit"></i> 수정하기
                    </button>
                    ` : ''}
                </div>
                <div style="display: flex; gap: 8px; align-items: center;">
                    <button type="button" class="btn-secondary" onclick="closeManageModal()">취소</button>
                    ${isScheduled ? `
                        <!-- 예약 중: 변경사항 저장 (예약 시각 유지) -->
                        <button type="submit" class="btn-primary" id="saveAnalysisBtn" data-mode="update-scheduled" style="padding: 12px 24px;">
                            <i class="fas fa-save"></i> 변경사항 저장
                        </button>
                    ` : hasAnalysis ? `
                        <!-- 이미 공개됨: 수정 모드 — 즉시발송 / 예약발송 / 조용히수정 -->
                        <button type="button" class="btn-primary" id="silentSaveBtn" onclick="silentSaveAnalysis()" disabled
                                style="opacity: 0.5; cursor: not-allowed; padding: 12px 24px; background: #64748b; border: none; color: white; border-radius: 8px; font-weight: 600;">
                            <i class="fas fa-volume-mute"></i> 조용히수정
                        </button>
                        <button type="submit" class="btn-primary" id="saveAnalysisBtn" data-mode="immediate" disabled style="opacity: 0.5; cursor: not-allowed; padding: 12px 24px;">
                            <i class="fas fa-paper-plane"></i> 즉시발송
                        </button>
                        <button type="button" class="btn-primary" id="scheduleAnalysisBtn" onclick="openScheduleModal()" disabled
                                style="opacity: 0.5; cursor: not-allowed; padding: 12px 24px; background: #ebe6f4; border: none; color: #4c1d95; border-radius: 8px; font-weight: 600;">
                            <i class="fas fa-clock"></i> 예약발송
                        </button>
                    ` : `
                        <!-- 최초 저장: 즉시발송 / 예약발송 (조용히수정 없음) -->
                        <button type="submit" class="btn-primary" id="saveAnalysisBtn" data-mode="immediate" style="padding: 12px 24px;">
                            <i class="fas fa-paper-plane"></i> 즉시발송
                        </button>
                        <button type="button" class="btn-primary" id="scheduleAnalysisBtn" onclick="openScheduleModal()"
                                style="padding: 12px 24px; background: #ebe6f4; border: none; color: #4c1d95; border-radius: 8px; font-weight: 600; cursor: pointer; font-family: inherit;">
                            <i class="fas fa-clock"></i> 예약발송
                        </button>
                    `}
                </div>
            </div>
        </form>
    `;
    
    container.innerHTML = html;
    
    // 이벤트 리스너 추가
    calculateModalPrice();
    toggleCorrectionStartDate();
    // 학습 방식(정규/자기주도)에 맞춰 프로그램 영역·종료일 슬롯·시작일 안내 초기 반영
    syncLearningModeUI();

    _manageForm = null;   // 수강 관리 표의 열린 입력칸 닫기(2026-10-12)
    // 개별분석 탭을 새로 그리면 수정 모드 해제(정지 블록은 읽기 전용으로). 무기한 정지 중이면 수동 날짜 칸에 안내 한 줄.
    _analysisEditing = false;
    _injectPauseNotes(app);

    // 추천 일정: 아직 일정을 한 번도 안 넣은 학생(최초 저장 전·예약 초안 없음)이면 빈칸에 미리 채움
    _schedSuggested.clear();
    _schedTouched.clear();
    const _sug = _parseScheduleSuggest(app.analysis_schedule_suggest);
    if (!hasAnalysis && !hasPendingDraft && _sug && !app.schedule_start) applyScheduleSuggestToForm(_sug, false);
    ['schedule_start', 'self_paced_end_date', 'correction_start_date', 'correction_end_date'].forEach(function(id) {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', function() { _schedTouched.add(id); });
    });

    // 픽스데이: 새 분석이고 열려 있으면 스위치를 켜서 연다(스라첨삭도 켜짐, K32). 추천 일정이 첨삭을 꺼도 그 뒤에 켜진다.
    if (_fixdayCtx && _fixdayCtx.defaultOn) _setFixday(true);
    else _applyPriceState();

    // 거부·조건부승인으로 저장된 경우 프로그램/일정/가격 섹션 비활성화 적용
    if (fillStatus === '거부' || fillStatus === '조건부승인') {
        setRejectionUIState(true);
    }

    // 결과 선택 옵션에 클릭 이벤트 추가
    // (저장 완료 후 읽기 전용 상태가 아닐 때 = 최초 저장 전 또는 예약 대기 중)
    if (!hasAnalysis) {
        document.querySelectorAll('.status-option').forEach(option => {
            option.addEventListener('click', function(e) {
                const value = this.getAttribute('data-value');
                selectStatus(value, e);
            });
        });
    }
    
    // 일정 계산 이벤트 (기간 세그먼트 변경은 setProgramSegment 내부에서 직접 호출)
    const scheduleStart = document.getElementById('schedule_start');
    if (scheduleStart) {
        scheduleStart.addEventListener('change', calculateModalEndDate);
    }
    
    // 첨삭 시작일 일·월요일 검증 이벤트
    const correctionStartDate = document.getElementById('correction_start_date');
    if (correctionStartDate) {
        correctionStartDate.addEventListener('change', validateCorrectionStartDate);
    }
    
    // 학생 유형·동의 기한 칸 상태(잠금·고정·추천 이유·예약 버튼). 시작일이 바뀌면 K17 경고를 다시 계산.
    const bookAccessToggle = document.getElementById('bookAccessToggle');
    _applyTypeWindowState();
    if (scheduleStart) scheduleStart.addEventListener('change', _applyTypeWindowState);
    // 결과 라디오가 어떤 경로로 바뀌든(칸 클릭·라벨 클릭) 기한 칸·시계 판단을 다시 맞춘다
    document.querySelectorAll('#statusOptionsContainer input[name="analysis_status"]').forEach(r => r.addEventListener('change', _applyTypeWindowState));
    // 즉시발송(submit 버튼)은 브라우저 필수 칸 검사가 먼저 돌아 잠긴 칸에 걸리므로, 누르는 순간 학생 유형·기한부터 확인한다
    const _submitBtn = document.getElementById('saveAnalysisBtn');
    if (_submitBtn) _submitBtn.addEventListener('click', function(e) {
        if (!_requireStudentType()) { e.preventDefault(); e.stopPropagation(); }
    });

    // 입문서 제공 토글 인터랙션 (즉시 DB 저장)
    if (bookAccessToggle) {
        bookAccessToggle.addEventListener('change', async function() {
            const slider = this.parentElement.querySelectorAll('span');
            const newValue = this.checked;
            if (newValue) {
                slider[0].style.background = '#38bdf8';
                slider[1].style.left = '25px';
            } else {
                slider[0].style.background = '#cbd5e1';
                slider[1].style.left = '3px';
            }
            try {
                await supabaseAPI.patch('applications', currentManageApp.id, { book_access_enabled: newValue });
                currentManageApp.book_access_enabled = newValue;
            } catch (e) {
                console.error('입문서 제공 토글 저장 실패:', e);
                alert('❌ 입문서 제공 설정 저장에 실패했습니다.');
                this.checked = !newValue;
                slider[0].style.background = !newValue ? '#38bdf8' : '#cbd5e1';
                slider[1].style.left = !newValue ? '25px' : '3px';
            }
        });
    }
}

// 첨삭 시작일 검증 — 일요일은 그대로 통과, 그 외 요일은 확인 후 진행 허용
function validateCorrectionStartDate() {
    const input = document.getElementById('correction_start_date');
    if (!input || !input.value) return;

    const selectedDate = new Date(input.value);
    const dayOfWeek = selectedDate.getDay();

    // 일요일(0)이면 아무 안내 없이 통과
    if (dayOfWeek === 0) return;

    // 일요일이 아니면 권장 안내 후 진행 여부를 확인 (개별 진행이라 다른 요일도 허용 가능)
    const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
    const dayName = dayNames[dayOfWeek];
    const proceed = confirm(
        `선택하신 날짜는 ${dayName}요일입니다.\n첨삭 시작일은 일요일을 권장드립니다.\n그래도 이 날짜로 진행하시겠어요?`
    );
    if (!proceed) {
        input.value = '';
    }
}

// 스라첨삭 시작일 토글
function toggleCorrectionStartDate() {
    const enabled = document.getElementById('correction_enabled').value === 'true';
    const wrapper = document.getElementById('correctionStartDateWrapper');
    const priceRow = document.getElementById('correctionPriceRow');
    const extWrapper = document.getElementById('correctionExtensionWrapper');
    if (wrapper) {
        wrapper.style.display = enabled ? '' : 'none';
    }
    if (priceRow) {
        priceRow.style.display = enabled ? '' : 'none';
    }
    // 연장은 첨삭이 켜진 학생에게만 의미가 있음
    if (extWrapper) {
        extWrapper.style.display = enabled ? '' : 'none';
    }
}

// 세그먼트 버튼 선택/비선택 스타일 적용 (공통)
function _applySegStyle(btn, on) {
    if (!btn) return;
    btn.style.background = on ? '#ffffff' : 'transparent';
    btn.style.color = on ? '#4c1d95' : '#64748b';
    btn.style.fontWeight = on ? '700' : '500';
    btn.style.boxShadow = on ? '0 1px 3px rgba(25,28,29,0.12)' : 'none';
}
function _setDisp(id, show) {
    const el = document.getElementById(id);
    if (el) el.style.display = show ? '' : 'none';
}

// 학습 방식 세그먼트 클릭(정규 과정 / 자기주도) — 숨은 self_paced 값 갱신 후 UI 동기화.
function setLearningMode(mode) {
    if (!_schedApplying) _schedTouched.add('self_paced');
    const input = document.getElementById('self_paced');
    if (input) input.value = (mode === 'selfpaced') ? 'true' : 'false';
    syncLearningModeUI();
}

// 현재 self_paced 상태에 맞춰 학습방식 세그먼트/프로그램 영역/종료일 슬롯/시작일 안내를 일괄 반영.
// (렌더 초기화 및 모드 전환 시 호출) 자기주도는 일반·Fast(24세트) 고정.
function syncLearningModeUI() {
    const sp = isSelfPacedOn();
    // 학습 방식 세그먼트 하이라이트
    _applySegStyle(document.getElementById('seg_mode_regular'), !sp);
    _applySegStyle(document.getElementById('seg_mode_selfpaced'), sp);
    // 자기주도면 저장 호환 위해 기간=Fast·트랙=일반 강제
    if (sp) {
        setProgramSegment('duration', 'fast', true);
        setProgramSegment('track', 'regular', true);
    }
    // 프로그램 영역: 정규 기간·트랙 vs 자기주도 카드
    _setDisp('regularProgramType', !sp);
    _setDisp('selfPacedCard', sp);
    // 종료일 슬롯: 정규 자동계산 vs 자기주도 완료 종료일
    _setDisp('scheduleEndWrapper', !sp);
    _setDisp('selfPacedEndWrapper', sp);
    // 시작일 요일 안내
    const startHint = document.getElementById('scheduleStartWeekdayHint');
    if (startHint) startHint.textContent = sp ? '(요일 제약 없음)' : '(일요일만)';
    // 정규 전환 시 종료일 재계산
    if (!sp) calculateModalEndDate();
}

// 자기주도 여부 조회 헬퍼
function isSelfPacedOn() {
    const sel = document.getElementById('self_paced');
    return !!(sel && sel.value === 'true');
}

// 프로그램 세그먼트(기간 fast/standard · 트랙 regular/australia) 선택.
// 저장 시 assigned_program 문자열로 재조립되며, 기간 변경 시 종료일을 다시 계산한다.
// skipRecalc: syncLearningModeUI 내부에서 중복 재계산을 막기 위한 플래그.
function setProgramSegment(group, val, skipRecalc) {
    if (!_schedApplying && group === 'duration') _schedTouched.add('program_duration');
    const input = document.getElementById('program_' + group);
    if (input) input.value = val;
    const opts = group === 'duration' ? ['fast', 'standard'] : ['regular', 'australia'];
    opts.forEach(function(opt) {
        _applySegStyle(document.getElementById('seg_' + group + '_' + opt), opt === val);
    });
    if (group === 'duration' && !skipRecalc) calculateModalEndDate();
}

// 추가옵션 스위치 토글(스라첨삭) — 숨은 input(value 'true'/'false')을 갱신하고
// 스위치 색·노브 위치 + 의존 UI(가격표·아코디언)를 함께 반영한다.
function toggleOptionSwitch(name) {
    if (!_schedApplying && name === 'correction_enabled') _schedTouched.add('correction_enabled');
    const input = document.getElementById(name);
    if (!input) return;
    const on = input.value !== 'true';
    input.value = on ? 'true' : 'false';
    const track = document.getElementById(name + '_track');
    const knob = document.getElementById(name + '_knob');
    if (track) track.style.background = on ? '#3b82f6' : '#cbd5e1';
    if (knob) knob.style.left = on ? '25px' : '3px';
    if (name === 'correction_enabled') { toggleCorrectionStartDate(); _syncCorrectionModeWrap(); calculateModalPrice(); }
}

// KST 기준 '다가오는 첫 일요일'(오늘이 일요일이면 오늘) → 'YYYY-MM-DD'.
// 연장 시작일 기본값. 텔레그램 원탭 처리의 upcomingSundayKST와 동일 규칙.
function _upcomingSundayStr() {
    const now = new Date();
    const add = (7 - now.getDay()) % 7;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + add);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
}

// 연장 시작일 자동값(진도 기반): 12세션 제출 완료면 다가오는 일요일,
// 아직이면 1학기 종료(시작+27일) 이후 첫 일요일 (둘 중 늦은 날). 텔레그램 원탭과 동일 규칙.
async function _computeExtStartForModal(app) {
    const base = _upcomingSundayStr();
    if (!app || !app.correction_start_date || !app.user_id) return base;
    let done = false;
    try {
        const rows = await supabaseAPI.query('correction_submissions',
            { 'user_id': `eq.${app.user_id}`, 'session_number': 'eq.12', 'select': 'task_type' });
        if (Array.isArray(rows)) {
            const w = rows.some(r => String(r.task_type || '').startsWith('writing'));
            const s = rows.some(r => String(r.task_type || '').startsWith('speaking'));
            done = w && s;
        }
    } catch (e) { console.warn('세션12 조회 실패(무시):', e); }
    if (done) return base;
    // 1학기 종료 = 첨삭 종료일 출처 1개(getCorrectionWindow). 종료일 없으면 시작+27일 폴백.
    const cEnd = new Date(getCorrectionWindow(app, 1).endYmd + 'T00:00:00');
    const endSun = new Date(cEnd);
    endSun.setDate(endSun.getDate() + ((7 - endSun.getDay()) % 7));   // 종료 이후 첫 일요일
    const baseD = new Date(base + 'T00:00:00');
    const pick = endSun.getTime() > baseD.getTime() ? endSun : baseD;  // 둘 중 늦은 날
    const m = String(pick.getMonth() + 1).padStart(2, '0');
    const d = String(pick.getDate()).padStart(2, '0');
    return `${pick.getFullYear()}-${m}-${d}`;
}

// 신청 시각을 'M/D HH:MM'로 (모달 신청 정보 줄 표시용)
function _fmtReqTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// 해당 학생의 '입금 대기(pending)' 연장 신청을 confirmed로 확정 (있을 때만).
async function _confirmExtensionRequest(userId) {
    const url = `${SUPABASE_URL}/rest/v1/correction_extension_requests?user_id=eq.${userId}&status=eq.pending`;
    await fetch(url, {
        method: 'PATCH',
        headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal'
        },
        body: JSON.stringify({ status: 'confirmed', confirmed_at: new Date().toISOString() })
    });
}

// ===== 첨삭 연장(13~24세션) 적용/해제 — 개별분석 저장과 분리된 즉시 액션 =====
// applications(대시보드용 미러) + correction_schedules(테스트룸 원본) 양쪽에 기록.
async function applyCorrectionExtension() {
    if (!currentManageApp) return;
    const input = document.getElementById('extension_start_date');
    const endInput = document.getElementById('extension_end_date');
    const btn = document.getElementById('applyExtensionBtn');
    const extStart = (input && input.value) ? input.value : '';
    // 연장 해제(시작일 비움)면 종료일도 무시. 시작일이 있을 때만 종료일 유효.
    const extEnd = extStart && endInput && endInput.value ? endInput.value : '';
    const enabled = !!extStart;
    const userId = currentManageApp.user_id;

    if (!userId) { alert('학생 user_id를 찾을 수 없습니다.'); return; }
    // [환불] 첨삭이 환불·중도포기된 학생에게는 연장을 걸 수 없다(해제는 가능). 계획서 S9.
    if (enabled && getActiveStop(currentManageApp, 'correction')) { alert('첨삭이 환불·중도포기 처리된 학생입니다. 연장을 적용할 수 없습니다. 먼저 환불을 철회하세요.'); return; }

    // 연장 종료일(자기주도형): 시작일·종료일이 둘 다 있을 때만 검증. 비우면 4주 고정(무영향).
    // 규칙·문구는 ①단계 1차(1~12) 종료일 검증과 동일. 단 대상 세션표는 extension_session_dates.
    if (enabled && extEnd) {
        const _es = new Date(extStart + 'T00:00:00');
        const _ee = new Date(extEnd + 'T00:00:00');
        if (_ee <= _es) {
            alert('⚠️ 연장 종료일은 시작일보다 뒤여야 합니다.');
            return;
        }
        const _extDays = Math.round((_ee - _es) / (24 * 60 * 60 * 1000)) + 1;
        if (_extDays < 12) {
            alert('연장 기간은 시작일·종료일 포함 최소 12일이어야 합니다.');
            return;
        }
        // 종료일을 기존과 다르게(특히 앞으로 당길 때) 바꾸면, 남은 세션이 [오늘~새 종료일]에 들어가는지 확인.
        if (extEnd !== (currentManageApp && currentManageApp.extension_end_date)) {
            try {
                const rows = await supabaseAPI.query('correction_schedules',
                    { 'user_id': `eq.${userId}`, 'select': 'extension_session_dates' });
                const raw = Array.isArray(rows) && rows[0] ? rows[0].extension_session_dates : null;
                const sd = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
                if (sd && Array.isArray(sd.dates)) {
                    const todayYmd = _kstTodayYmd();
                    const remaining = sd.dates.filter(x => x >= todayYmd).length;
                    const _td = new Date(todayYmd + 'T00:00:00');
                    const win = Math.round((_ee - _td) / (24 * 60 * 60 * 1000)) + 1;
                    if (win < remaining) {
                        alert(`남은 세션 ${remaining}개를 넣기엔 기간이 부족합니다(오늘~종료일 ${win}일).`);
                        return;
                    }
                }
            } catch (e) { console.warn('연장 종료일 남은 창 검증 조회 실패(무시):', e); }
        }
    }

    if (enabled) {
        if (!confirm(`${currentManageApp.name || '학생'}님의 13~24세션을 ${extStart}부터 열겠습니까?`)) return;
    } else {
        if (!confirm('연장을 해제하시겠습니까?\n13~24세션이 학생 화면에서 숨겨집니다.')) return;
    }

    if (btn) { btn.disabled = true; btn.textContent = '처리 중...'; }
    try {
        // 1) applications 미러 (대시보드/신청상세가 읽음)
        await supabaseAPI.patch('applications', currentManageApp.id, {
            extension_enabled: enabled,
            extension_start_date: extStart || null,
            extension_end_date: enabled ? (extEnd || null) : null
        });
        currentManageApp.extension_enabled = enabled;
        currentManageApp.extension_start_date = extStart || null;
        // 알림톡 함수(maybeSendExtensionAlimTalk)가 getCorrectionWindow(…,2)로 읽으므로 PATCH 직후·알림톡 전에 갱신.
        currentManageApp.extension_end_date = enabled ? (extEnd || null) : null;

        // 2) correction_schedules 원본 (테스트룸이 읽음)
        await upsertCorrectionExtensionSchedule(userId, enabled, extStart || null, enabled ? (extEnd || null) : null);

        // 3) 첨삭 연장 완료 알림톡 — 켤 때 & 아직 미발송일 때만 1회 (실패해도 연장 적용은 유지)
        if (enabled) {
            try {
                await maybeSendExtensionAlimTalk(userId, extStart);
            } catch (e) {
                console.warn('연장 알림톡 처리 실패(무시):', e);
            }
            // 이 학생의 '입금 대기' 연장 신청이 있으면 확정 처리 → 목록 배지 사라짐 (있을 때만)
            try {
                await _confirmExtensionRequest(userId);
                if (typeof pendingExtensionByUser !== 'undefined') delete pendingExtensionByUser[userId];
            } catch (e) {
                console.warn('연장 신청 확정 처리 실패(무시):', e);
            }
        }

        alert(enabled
            ? '✅ 연장 적용 완료 — 학생 화면에 13~24세션이 열렸습니다.'
            : '✅ 연장 해제 완료.');
    } catch (e) {
        console.error('첨삭 연장 적용 실패:', e);
        alert('❌ 연장 적용에 실패했습니다.\n\n' + (e.message || ''));
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '연장 적용'; }
    }
}

// correction_schedules에 연장 필드 UPSERT (on_conflict=user_id).
// 행이 없을 경우(신규 insert)에도 NOT NULL 제약을 만족하도록 1학기 기준값을 함께 보냄.
async function upsertCorrectionExtensionSchedule(userId, enabled, extStartDate, extEndDate) {
    const url = `${SUPABASE_URL}/rest/v1/correction_schedules?on_conflict=user_id`;
    const body = {
        user_id: userId,
        extension_enabled: enabled,
        extension_start_date: extStartDate,
        extension_end_date: enabled ? (extEndDate || null) : null
    };
    // 행이 없을 때만 의미가 있는 안전장치(행이 있으면 동일 값 재기록)
    if (currentManageApp && currentManageApp.correction_start_date) {
        body.start_date = currentManageApp.correction_start_date;
        body.duration_weeks = 4;
    }

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation,resolution=merge-duplicates'
        },
        body: JSON.stringify(body)
    });

    if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(errBody.message || `correction_schedules 연장 UPSERT 실패: ${response.status}`);
    }
    return await response.json();
}

// ===== 첨삭 연장 완료 알림톡(50227) 발송 =====
// correction_schedules.extension_notify_sent 플래그로 중복 발송 방지 — 학생당 1회.
// 발송 성공 시에만 플래그를 set하므로, 실패하면 다음 연장 적용 때 재시도된다.
async function maybeSendExtensionAlimTalk(userId, extStart) {
    if (!currentManageApp || !currentManageApp.phone || !extStart) return;

    // 1) 이미 발송했는지 확인 (correction_schedules)
    const checkUrl = `${SUPABASE_URL}/rest/v1/correction_schedules?user_id=eq.${userId}&select=extension_notify_sent`;
    const checkResp = await fetch(checkUrl, {
        headers: { 'apikey': SUPABASE_ANON_KEY, 'Authorization': `Bearer ${SUPABASE_ANON_KEY}` }
    });
    const rows = await checkResp.json();
    if (Array.isArray(rows) && rows[0] && rows[0].extension_notify_sent === true) {
        console.log('연장 알림톡 이미 발송됨 — 스킵');
        return;
    }

    // 2) 일정 계산: 연장 시작일 ~ 종료일. 종료 = 첨삭 종료일 출처 1개(getCorrectionWindow, phase 2).
    //    ①단계에서는 extension_end_date가 항상 null이라 결과 동일(시작+27일). 출처만 통일.
    const startD = new Date(extStart + 'T00:00:00');
    const endD = new Date(getCorrectionWindow({ extension_start_date: extStart, extension_end_date: currentManageApp.extension_end_date }, 2).endYmd + 'T00:00:00');
    const fmt = (d) => `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;

    // 3) 발송 (회차: 첫 연장 = 1회차. 다회 연장 도입 시 회차 카운터로 교체)
    const res = await sendKakaoAlimTalk('correction_extension_complete', {
        name: currentManageApp.name,
        phone: currentManageApp.phone,
        app_id: currentManageApp.id,
        round: '1',
        start_date: fmt(startD),
        end_date: fmt(endD)
    });

    // 4) 성공 시에만 플래그 set
    if (res && res.success) {
        const patchUrl = `${SUPABASE_URL}/rest/v1/correction_schedules?user_id=eq.${userId}`;
        await fetch(patchUrl, {
            method: 'PATCH',
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                'Content-Type': 'application/json',
                'Prefer': 'return=minimal'
            },
            body: JSON.stringify({
                extension_notify_sent: true,
                extension_notify_sent_at: new Date().toISOString()
            })
        });
    } else {
        console.warn('연장 알림톡 발송 실패 — 플래그 미설정(다음에 재시도):', res);
    }
}

// 모달 내 가격 계산
function calculateModalPrice() {
    // 계산은 _modalPriceParts() 한 곳(저장도 같은 함수를 쓴다)
    const p = _modalPriceParts();
    const restart = p.restart;
    const additionalDiscount = p.additionalDiscount;
    const correctionFee = p.correctionFee;
    const basePrice = p.basePrice - p.examSupport;
    const deposit = p.deposit;
    const finalPrice = p.finalPrice;
    const corrPriceCell = document.querySelector('#correctionPriceRow td:last-child');
    if (corrPriceCell) corrPriceCell.textContent = p.correctionLabel;
    const corrOptionPrice = document.getElementById('correctionOptionPrice');
    if (corrOptionPrice) corrOptionPrice.textContent = p.fixday ? '무료 (픽스데이)' : '+200,000원';
    // 픽스데이면 할인 칸 글자도 상태 값으로 맞춘다(칸은 표시만)
    const _discEl = document.getElementById('additional_discount');
    if (p.fixday && _discEl && String(_discEl.value) !== String(FIXDAY_DISCOUNT)) _discEl.value = FIXDAY_DISCOUNT;
    
    document.getElementById('displayAdditionalDiscount').textContent = '-' + additionalDiscount.toLocaleString() + '원';
    document.getElementById('displayFinalPrice').textContent = finalPrice.toLocaleString() + '원';

    // 추가 할인 상한(2026-10-23): 고정 79만 대신 "최종 금액이 0원이 되는 지점"(수강료+첨삭+보증금).
    // 첨삭 켜고 끌 때마다 같이 바뀜. 저장은 form.reportValidity()를 거치므로 넘으면 저장이 막힌다.
    const discountEl = document.getElementById('additional_discount');
    if (discountEl) {
        if (restart || p.fixday) {
            discountEl.removeAttribute('max');
            discountEl.setCustomValidity('');
        } else {
            const maxDiscount = basePrice + correctionFee + deposit;
            discountEl.max = maxDiscount;
            discountEl.setCustomValidity(additionalDiscount > maxDiscount
                ? `최종 금액이 마이너스가 됩니다. 추가 할인은 최대 ${maxDiscount.toLocaleString()}원까지 입력할 수 있어요.`
                : '');
        }
    }
    
    // 추가 할인 금액에 따라 할인 사유란 표시/숨김
    const reasonWrapper = document.getElementById('discountReasonWrapper');
    if (reasonWrapper) {
        reasonWrapper.style.display = additionalDiscount > 0 ? 'block' : 'none';
    }
}

// 결과 선택 시각적 피드백
function selectStatus(value, event) {
    if (event) event.preventDefault();

    // 모든 옵션의 라디오 버튼 체크 해제
    document.querySelectorAll('#statusOptionsContainer input[type="radio"]').forEach(radio => {
        radio.checked = false;
    });

    // 선택 표시는 테두리가 아니라 면 채움과 아이콘 색으로 한다 (DESIGN.md: No-Line Rule)
    const TONE = {
        '승인':       { bg: '#e4f3e9', icon: '#2f855a' },
        '조건부승인': { bg: '#fbecd2', icon: '#b45309' },
        '거부':       { bg: '#fbeae6', icon: '#a53b22' }
    };

    // 모든 옵션 스타일 초기화
    document.querySelectorAll('.status-option').forEach(option => {
        option.style.background = '#ffffff';
        const icon = option.querySelector('i');
        const label = option.querySelector('div');
        if (icon) icon.style.color = '#cbd5e1';
        if (label) label.style.color = '#94a3b8';
    });

    // 선택된 라디오 버튼 체크
    const selectedRadio = document.querySelector(`#statusOptionsContainer input[value="${value}"]`);
    if (selectedRadio) {
        selectedRadio.checked = true;
    }

    // 선택된 옵션 스타일 적용
    const selectedOption = document.querySelector(`.status-option[data-value="${value}"]`);
    const tone = TONE[value];
    if (selectedOption && tone) {
        selectedOption.style.background = tone.bg;
        const icon = selectedOption.querySelector('i');
        const label = selectedOption.querySelector('div');
        if (icon) icon.style.color = tone.icon;
        if (label) label.style.color = '#1e293b';
    }

    // 거부·조건부승인 시 프로그램/일정/가격 섹션 비활성화 (조건부승인은 아직 협의 전이라 미정)
    setRejectionUIState(value === '거부' || value === '조건부승인');
    // 결과가 바뀌면 동의 기한 칸(조건부·거부면 숨김)·시계 판단·예약 버튼을 다시 맞춘다
    _applyTypeWindowState();
}

// 거부·조건부승인 선택 시 프로그램 배정/일정/가격 정보 섹션 비활성화 처리
// (조건부승인은 아직 학생과 협의 전 단계라 프로그램·가격·일정을 미정으로 둔다)
function setRejectionUIState(isRejected) {
    // 실제 입력 필드(날짜/숫자/텍스트)는 disabled 처리
    const fieldNames = [
        'schedule_start',
        'correction_start_date',
        'correction_end_date',
        'self_paced_end_date',
        'additional_discount',
        'discount_reason'
    ];
    fieldNames.forEach(name => {
        const el = document.querySelector(`[name="${name}"]`);
        if (el) el.disabled = isRejected;
    });

    // 세그먼트(학습방식·기간·트랙) / 추가옵션 토글은 커스텀 컨트롤 → 컨테이너 클릭 차단으로 비활성화
    ['modeSegmentWrap', 'regularProgramType', 'optionToggles'].forEach(id => {
        const c = document.getElementById(id);
        if (c) c.style.pointerEvents = isRejected ? 'none' : 'auto';
    });

    // required 토글 (시작일만 — 프로그램은 커스텀 세그먼트라 저장 시 JS로 검증)
    const startEl = document.querySelector('[name="schedule_start"]');
    if (startEl) {
        if (isRejected) startEl.removeAttribute('required');
        else startEl.setAttribute('required', '');
    }

    // 시각적 그레이아웃
    ['formGroup-program', 'formGroup-options', 'formGroup-price'].forEach(id => {
        const g = document.getElementById(id);
        if (g) g.style.opacity = isRejected ? '0.5' : '';
    });

    // 픽스데이 스위치·할인 칸 잠금을 다시 맞춘다(위에서 할인 칸 disabled를 풀었어도 픽스데이면 잠김 유지)
    _applyPriceState();
}

// 모달 내 종료일 계산 (기간 세그먼트 program_duration 기준)
function calculateModalEndDate() {
    const startInput = document.getElementById('schedule_start');
    const endInput = document.getElementById('schedule_end');
    if (!startInput || !endInput) return;
    const durationEl = document.getElementById('program_duration');
    const duration = durationEl ? durationEl.value : '';

    if (!startInput.value || !duration) {
        return;
    }

    // 자기주도(Self-Paced)는 시작 요일 제약이 없다. 종료일도 관리자가 직접 입력하므로
    // 여기서 챌린지 종료일 자동계산을 하지 않는다.
    if (typeof isSelfPacedOn === 'function' && isSelfPacedOn()) {
        return;
    }

    const startDate = new Date(startInput.value);
    const dayOfWeek = startDate.getDay();

    // 일요일(0)이 아니면 경고
    if (dayOfWeek !== 0) {
        alert('⚠️ 시작일은 일요일만 선택 가능합니다.\n가장 가까운 일요일을 선택해주세요.');
        startInput.value = '';
        endInput.value = '';
        return;
    }

    // 기간에 따라 주수 결정 (fast=4주 / standard=8주)
    const weeks = duration === 'fast' ? 4 : 8;

    // 종료일 계산: 시작일 + weeks주 후 토요일 + 일시정지로 밀린 일수(정지 이력 없으면 0 — 2026-10-08)
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + (weeks * 7) - 1 + _pauseShiftDaysFrom(currentManageApp, 'challenge', startInput.value));

    // ISO 형식으로 변환
    const endDateString = endDate.toISOString().split('T')[0];
    endInput.value = endDateString;
}

// correction_schedules UPSERT (첨삭 스케줄 자동 생성/업데이트)
// endDate = 첨삭 종료일(비우면 null → 테스트룸/공홈에서 4주 고정 폴백).
async function upsertCorrectionSchedule(userId, startDate, endDate) {
    const url = `${SUPABASE_URL}/rest/v1/correction_schedules?on_conflict=user_id`;

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=representation,resolution=merge-duplicates'
        },
        body: JSON.stringify({
            user_id: userId,
            start_date: startDate,
            duration_weeks: 4,
            end_date: endDate || null
        })
    });
    
    if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(errBody.message || `correction_schedules UPSERT 실패: ${response.status}`);
    }
    
    return await response.json();
}

// ===== 조용히수정 (알림톡 없이 저장) =====
function silentSaveAnalysis() {
    const form = document.getElementById('modalAnalysisForm');
    if (!form) return;
    if (!_requireStudentType()) return;
    if (!form.reportValidity()) return;

    window._scheduledMode = 'silent';
    form.requestSubmit();
}

// ===== 분석 저장 =====
// 호출 모드 (saveAnalysisBtn 의 data-mode 또는 _scheduledMode 임시 플래그):
//   - 'immediate'         : 즉시 저장 + 알림톡 즉시 발송 (기존 동작)
//   - 'silent'            : 즉시 저장 + 알림톡 발송 안 함 (조용히수정)
//   - 'scheduled'         : 예약 저장 (DB는 pending 컬럼에 보관, 알림톡은 cron이 발송)
//   - 'update-scheduled'  : 예약 대기 중인 분석 내용만 수정 (예약 시각은 유지)
async function saveModalAnalysis(event) {
    event.preventDefault();

    const form = event.target;
    const saveBtn = document.getElementById('saveAnalysisBtn');
    // 학생 유형·동의 기한을 고르지 않았으면 저장하지 않는다(A3)
    if (!_requireStudentType()) { window._scheduledMode = null; window._scheduledAtIso = null; return; }
    // openScheduleModal()이 _scheduledMode='scheduled'와 _scheduledAtIso를 세팅하고 폼을 submit함.
    let mode = window._scheduledMode || (saveBtn?.dataset?.mode || 'immediate');
    const scheduledAtIso = window._scheduledAtIso || null;
    // 한 번 사용했으면 즉시 클리어 (다음 저장 시 영향 방지)
    window._scheduledMode = null;
    window._scheduledAtIso = null;

    // 기한 시계 판단(구현안 2-2): 처음 / 다시 / 없음. 잠긴 칸은 저장된 값으로 판단한다.
    const mergedApp = _mergedAnalysisApp();
    const clockAction = _agreeClockAction(mergedApp, currentManageApp);
    const typeVal = _formStudentType();                       // 'free' | 'enroll'
    const windowVal = _formAgreeWindow();                     // 24 | 72 | 120
    const typeLocked = !!(_promoToggleCtx && (_promoToggleCtx.lockReason || _promoToggleCtx.restart));
    if (clockAction === 'again' && (mode === 'scheduled' || mode === 'update-scheduled')) {
        alert('유형이나 기한을 바꾼 경우에는 예약발송을 쓸 수 없어요.\n즉시발송이나 조용히수정으로 저장해주세요.');
        return;
    }
    const typeChangeLine = clockAction === 'again' ? '\n\n' + _agreeRestartNotice(mergedApp) : '';

    // 모드별 confirm 메시지
    let confirmMsg;
    if (mode === 'scheduled') {
        const kstStr = formatScheduledAtKst(scheduledAtIso);
        confirmMsg = `예약 발송으로 저장하시겠습니까?\n\n📅 ${kstStr}에\n   학생에게 공개 + 알림톡 발송됩니다.\n\n발송 전까지 분석 내용을 자유롭게 수정하실 수 있습니다.`;
    } else if (mode === 'update-scheduled') {
        confirmMsg = '변경사항을 저장하시겠습니까?\n\n예약 시각은 그대로 유지됩니다.';
    } else if (mode === 'silent') {
        confirmMsg = '알림톡 없이 조용히 수정하시겠습니까?\n\n내용은 저장되지만 학생에게 알림톡이 발송되지 않습니다.' + typeChangeLine;
    } else {
        confirmMsg = '개별분석을 즉시 저장하고 알림톡을 발송하시겠습니까?\n\n학생이 즉시 확인하고 동의할 수 있습니다.' + typeChangeLine;
    }
    if (!confirm(confirmMsg)) return;

    const formData = new FormData(form);

    // 가격 계산
    // 거부·조건부승인은 프로그램/가격/일정을 비워서 저장한다.
    // (거부=종료 / 조건부승인=아직 협의 전. 승인으로 전환 저장할 때 새로 채워짐)
    const blankProgramFields = formData.get('analysis_status') === '거부'
        || formData.get('analysis_status') === '조건부승인';

    // 일시정지 이력이 있는 학생: 시작일은 정지 시작일보다 앞으로만(그 뒤는 "리셋" 몫) — 2026-10-08 규칙 1
    if (!blankProgramFields) {
        const guardMsg = _pauseStartGuardMsg(currentManageApp, 'challenge', formData.get('schedule_start'), '내벨업챌린지 시작일')
            || (formData.get('correction_enabled') === 'true'
                ? _pauseStartGuardMsg(currentManageApp, 'correction', formData.get('correction_start_date'), '첨삭 시작일') : null);
        if (guardMsg) { alert(guardMsg); return; }
    }
    // 재시작(수강 2, 2026-10-16): 수강료 0 · 시험료 지원 0(유지라서 다시 안 뺌) · 추가할인 0 · 첨삭(새로 20만/다시 0) · 보증금 10만 → 10만 또는 30만
    // 가격은 화면 미리보기와 같은 _modalPriceParts() (픽스데이: 할인 100,000 · 사유 '픽스데이' · 첨삭 0원)
    const priceParts = _modalPriceParts();
    const isRestartSave = priceParts.restart;
    const correctionEnabled = priceParts.correctionEnabled;
    const correctionMode = !correctionEnabled ? 'none' : priceParts.correctionMode;
    const basePrice = priceParts.basePrice;
    const examSupport = priceParts.examSupport;
    const additionalDiscount = priceParts.additionalDiscount;
    const correctionFee = priceParts.correctionFee;
    const finalPrice = priceParts.finalPrice;
    const discountReasonVal = priceParts.discountReason;
    // 픽스데이 회차: 잠긴 학생(동의·기한 지남)은 키를 빼서 저장값 유지(E4). 그 밖에는 켜짐이면 회차 번호, 아니면 null(E5).
    const fixdayFields = (_fixdayCtx && _fixdayCtx.lockReason)
        ? {}
        : { fixday_round_id: (!blankProgramFields && priceParts.fixday && _fixdayCtx.roundId) ? _fixdayCtx.roundId : null };

    // 프로그램: 기간(fast/standard) × 트랙(regular/australia) 세그먼트 → 기존 캐노니컬 문자열로 재조립.
    // (저장값은 종전과 100% 동일 → 대시보드·계약·테스트룸 등 다운스트림 파싱 로직 무변경)
    let programDuration = formData.get('program_duration') || '';
    let programTrack = formData.get('program_track') || 'regular';
    // 자기주도는 일반·Fast(24세트) 고정 — 잘못된 조합이 저장되지 않도록 방어적으로 강제.
    if (formData.get('self_paced') === 'true') {
        programDuration = 'fast';
        programTrack = 'regular';
    }
    const reconstructedProgram = programDuration
        ? ('내벨업챌린지' + (programTrack === 'australia' ? ' Australia' : '') + ' - ' + (programDuration === 'fast' ? 'Fast' : 'Standard'))
        : null;
    // 승인(프로그램을 채우는 상태)인데 기간 미선택이면 저장 불가
    if (!blankProgramFields && !programDuration) {
        alert('⚠️ 프로그램 기간(Fast / Standard)을 선택해주세요.');
        return;
    }

    // 자기주도(Self-Paced): 시작일~완료 종료일 사이에 24세트를 자동 배분. 첨삭과 병행 가능.
    const selfPacedEnabled = formData.get('self_paced') === 'true';
    const selfPacedEndDate = formData.get('self_paced_end_date') || null;
    // 자기주도 ON(프로그램을 채우는 상태)이면 종료일 필수 + 시작일보다 뒤여야 함
    if (selfPacedEnabled && !blankProgramFields) {
        const spStart = formData.get('schedule_start');
        if (!selfPacedEndDate) {
            alert('⚠️ 자기주도를 켜면 완료 종료일을 입력해야 합니다.');
            return;
        }
        if (spStart && new Date(selfPacedEndDate) <= new Date(spStart)) {
            alert('⚠️ 자기주도 완료 종료일은 시작일보다 뒤여야 합니다.');
            return;
        }
    }

    // 첨삭 종료일(자기주도형): 시작일·종료일이 둘 다 있을 때만 검증. 비우면 4주 고정(무영향).
    const correctionStartVal = formData.get('correction_start_date') || null;
    const correctionEndVal = formData.get('correction_end_date') || null;
    if (correctionEnabled && !blankProgramFields && correctionStartVal && correctionEndVal) {
        const _cs = new Date(correctionStartVal + 'T00:00:00');
        const _ce = new Date(correctionEndVal + 'T00:00:00');
        if (_ce <= _cs) {
            alert('⚠️ 첨삭 종료일은 시작일보다 뒤여야 합니다.');
            return;
        }
        const _corrDays = Math.round((_ce - _cs) / (24 * 60 * 60 * 1000)) + 1;
        if (_corrDays < 12) {
            alert('첨삭 기간은 시작일·종료일 포함 최소 12일이어야 합니다.');
            return;
        }
        // 종료일을 기존과 다르게(특히 앞으로 당길 때) 바꾸면, 남은 세션이 [오늘~새 종료일]에 들어가는지 확인.
        if (correctionEndVal !== (currentManageApp && currentManageApp.correction_end_date)) {
            try {
                const uid = currentManageApp && currentManageApp.user_id;
                const rows = uid ? await supabaseAPI.query('correction_schedules',
                    { 'user_id': `eq.${uid}`, 'select': 'session_dates' }) : null;
                const raw = Array.isArray(rows) && rows[0] ? rows[0].session_dates : null;
                const sd = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
                if (sd && Array.isArray(sd.dates)) {
                    const todayYmd = _kstTodayYmd();
                    // 오늘 포함(테스트룸 재배분 규칙과 동일): 테스트룸 생성기는 '오늘보다 이른 날짜(< today)'만
                    // 보존하고 오늘 포함 나머지를 [오늘~종료일]에 재배분한다. 오늘 배정 세션도 재배분 대상이라 카운트 포함.
                    const remaining = sd.dates.filter(x => x >= todayYmd).length;
                    const _td = new Date(todayYmd + 'T00:00:00');
                    const win = Math.round((_ce - _td) / (24 * 60 * 60 * 1000)) + 1;
                    if (win < remaining) {
                        alert(`남은 세션 ${remaining}개를 넣기엔 기간이 부족합니다(오늘~종료일 ${win}일).`);
                        return;
                    }
                }
            } catch (e) { console.warn('첨삭 종료일 남은 창 검증 조회 실패(무시):', e); }
        }
    }

    const isIncentive = isRestartSave ? false : (typeVal === 'free');   // 수강 2는 항상 수강 희망
    // 기간은 처음·다시일 때만 저장(배포 전에 보낸 학생을 그대로 고치면 옛 기한 유지, K16). 추천 이유는 무료 분석만.
    const saveWindow = (clockAction === 'first' || clockAction === 'again') ? (isIncentive ? windowVal : 24) : undefined;
    const reasonText = (document.getElementById('analysis_recommend_reason')?.value || '').trim();
    const typeFields = {
        ...(typeLocked && !isRestartSave ? {} : { is_incentive_applicant: isIncentive }),
        ...(saveWindow !== undefined ? { analysis_agree_window_hours: saveWindow } : {}),
        ...(isIncentive ? { analysis_recommend_reason: reasonText || null } : {})
    };
    const nowMs = Date.now();

    // === 분기: 예약 발송 ===
    if (mode === 'scheduled' || mode === 'update-scheduled') {
        // pending 컬럼에 저장 (정식 컬럼은 건드리지 않음 → 학생에게 공개되지 않음)
        const assignedProgramVal = blankProgramFields ? null : reconstructedProgram;
        const pendingPayload = {
            assigned_program: assignedProgramVal,
            course_track: (assignedProgramVal && assignedProgramVal.includes('Australia')) ? 'australia' : 'regular',
            correction_enabled: blankProgramFields ? false : correctionEnabled,
            correction_start_date: blankProgramFields ? null : (correctionEnabled ? (formData.get('correction_start_date') || null) : null),
            correction_end_date: (blankProgramFields || !correctionEnabled || !formData.get('correction_start_date')) ? null : (formData.get('correction_end_date') || null),
            correction_fee: blankProgramFields ? 0 : correctionFee,
            program_price: blankProgramFields ? null : basePrice,
            discount_amount: blankProgramFields ? null : examSupport,
            additional_discount: blankProgramFields ? 0 : additionalDiscount,
            discount_reason: blankProgramFields ? '' : discountReasonVal,
            final_price: blankProgramFields ? null : finalPrice,
            ...fixdayFields,
            schedule_start: blankProgramFields ? null : formData.get('schedule_start'),
            schedule_end: blankProgramFields ? null : formData.get('schedule_end'),
            self_paced: blankProgramFields ? false : selfPacedEnabled,
            self_paced_end_date: (blankProgramFields || !selfPacedEnabled) ? null : selfPacedEndDate,
            // 학생 유형은 넣는다(공개 SQL이 첫 도착 알림톡 종류를 고름). 잠긴 학생은 저장된 확정값만(비어 있으면 키를 빼서 공개 SQL이 원래 값을 유지).
            // 기간은 '처음'일 때만, 추천 이유는 무료 분석만.
            ...((typeLocked && !isRestartSave)
                ? ((currentManageApp.is_incentive_applicant === true || currentManageApp.is_incentive_applicant === false) ? { is_incentive_applicant: currentManageApp.is_incentive_applicant } : {})
                : { is_incentive_applicant: isIncentive }),
            ...(saveWindow !== undefined ? { analysis_agree_window_hours: saveWindow } : {}),
            ...(isIncentive ? { analysis_recommend_reason: reasonText || null } : {}),
            // 수정 여부: analysis_first_saved_at가 이미 있으면 = 이전에 공개한 적 있음 = 수정
            is_analysis_update: !!currentManageApp.analysis_first_saved_at
        };

        const updateData = {
            analysis_status_pending: formData.get('analysis_status'),
            analysis_content_pending: formData.get('analysis_content'),
            analysis_pending_payload: pendingPayload,
            ...(isRestartSave ? { correction_mode: blankProgramFields ? null : correctionMode } : {})
        };
        // 재시작 첨삭 '다시'·'새로'(수강 1 첨삭 기록이 있을 때): 보관 이동은 학생 공개 전이라도 지금 한다(처리 중 피드백이 있으면 서버가 거부)
        if (isRestartSave && !blankProgramFields && correctionEnabled) {
            const moved = await _restartArchiveIfNeeded(currentManageApp, correctionMode);
            if (moved === false) return;
        }
        // 'scheduled' 모드일 때만 예약 시각 새로 세팅. 'update-scheduled'는 시각 유지.
        if (mode === 'scheduled') {
            updateData.analysis_alimtalk_scheduled_at = scheduledAtIso;
        }

        try {
            const updatedApp = await supabaseAPI.patch('applications', currentManageApp.id, updateData);
            if (!updatedApp) { alert('❌ 저장에 실패했습니다.'); return; }

            currentManageApp = updatedApp;

            if (mode === 'scheduled') {
                const kstStr = formatScheduledAtKst(updatedApp.analysis_alimtalk_scheduled_at);
                alert(`✅ 예약 저장 완료!\n\n🕐 ${kstStr}에\n   학생에게 공개 + 알림톡 발송됩니다.\n\n발송 전까지 자유롭게 수정하실 수 있습니다.`);
            } else {
                alert('✅ 변경사항이 저장되었습니다.\n\n예약 시각은 그대로 유지됩니다.');
            }
            loadModalTab('analysis');
        } catch (error) {
            console.error('Save scheduled analysis error:', error);
            alert('❌ 오류가 발생했습니다.\n\n' + (error.message || ''));
        }
        return;
    }

    // === 분기: 즉시 저장 + 발송 (기존 동작) ===
    const immediateProgram = blankProgramFields ? null : reconstructedProgram;
    const updateData = {
        analysis_status: formData.get('analysis_status'),
        assigned_program: immediateProgram,
        course_track: (immediateProgram && immediateProgram.includes('Australia')) ? 'australia' : 'regular',
        correction_enabled: blankProgramFields ? false : correctionEnabled,
        correction_start_date: blankProgramFields ? null : (correctionEnabled ? (formData.get('correction_start_date') || null) : null),
        correction_end_date: (blankProgramFields || !correctionEnabled || !formData.get('correction_start_date')) ? null : (formData.get('correction_end_date') || null),
        // 첨삭을 끄면 연장(13~24세션)도 함께 해제 (고아 데이터 방지)
        ...((blankProgramFields || !correctionEnabled) ? { extension_enabled: false, extension_start_date: null, extension_end_date: null } : {}),
        // 첨삭을 끄면 열려 있는 첨삭 정지(진행 중·예약)도 종료 — 다시 켤 때 옛 정지가 살아나 잠기는 것 방지 (2026-10-08 규칙 4)
        ...(((blankProgramFields || !correctionEnabled) && currentManageApp.correction_enabled && _hasOpenPause(currentManageApp, 'correction'))
            ? { correction_pauses: _closedPauseEntries(getPauseEntries(currentManageApp, 'correction'), '첨삭 해제로 종료') } : {}),
        correction_fee: blankProgramFields ? 0 : correctionFee,
        program_price: blankProgramFields ? null : basePrice,
        discount_amount: blankProgramFields ? null : examSupport,
        additional_discount: blankProgramFields ? 0 : additionalDiscount,
        discount_reason: blankProgramFields ? '' : discountReasonVal,
        final_price: blankProgramFields ? null : finalPrice,
        ...fixdayFields,
        schedule_start: blankProgramFields ? null : formData.get('schedule_start'),
        schedule_end: blankProgramFields ? null : formData.get('schedule_end'),
        self_paced: blankProgramFields ? false : selfPacedEnabled,
        self_paced_end_date: (blankProgramFields || !selfPacedEnabled) ? null : selfPacedEndDate,
        analysis_content: formData.get('analysis_content'),
        analysis_saved_at: nowMs,
        current_step: 2,
        status: '개별분석완료',
        ...typeFields,
        ...(isRestartSave ? { correction_mode: blankProgramFields ? null : correctionMode } : {}),
        // 즉시 저장 시 예약 데이터가 남아있으면 정리 (이론상 이 분기는 isScheduled=false 상태에서만 도달하지만 안전장치)
        analysis_alimtalk_scheduled_at: null,
        analysis_status_pending: null,
        analysis_content_pending: null,
        analysis_pending_payload: null
    };

    // 동의 기한 시계: '처음'(승인 공개 이력 없음)·'다시'(보낸 뒤 유형·기간이 바뀌었거나 승인이 아니었다가 다시 승인)면
    // 저장 순간부터 새로 시작한다. 기준 시각을 옮기고 다시 열기 시각·두 마감 알림 기록을 비워
    // 학생 화면·목록·리마인드가 모두 같은 새 기한을 쓰게 한다. '없음'(승인 상태에서 내용만 수정)은 기존 기한 유지.
    const deadlineRestarted = clockAction === 'first' || clockAction === 'again';
    if (deadlineRestarted) _restartAgreeClock(updateData, nowMs);
    // 무료 분석을 처음·다시 보낼 때 입문서를 켠다(끄지는 않음, K12)
    if (deadlineRestarted && isIncentive) updateData.book_access_enabled = true;

    // 재시작 첨삭 '다시'·'새로'(수강 1 첨삭 기록이 있을 때): 일정표를 새로 쓰기 전에 옛 기록을 보관함으로. 거부되면 저장 중단.
    if (isRestartSave && !blankProgramFields && correctionEnabled) {
        const moved = await _restartArchiveIfNeeded(currentManageApp, correctionMode);
        if (moved === false) return;
    }

    try {
        const updatedApp = await supabaseAPI.patch('applications', currentManageApp.id, updateData);

        if (updatedApp) {
            // 첨삭 포함일 때 correction_schedules UPSERT
            if (correctionEnabled && updateData.correction_start_date) {
                try {
                    const userId = updatedApp.user_id || currentManageApp.user_id;
                    await upsertCorrectionSchedule(userId, updateData.correction_start_date, updateData.correction_end_date);
                    console.log('✅ correction_schedules UPSERT 완료');
                } catch (e) {
                    console.error('correction_schedules UPSERT 실패:', e);
                    alert('⚠️ 첨삭 스케줄 저장에 실패했습니다. 테스트룸 쪽에서 수동 확인이 필요합니다.\n\n에러: ' + e.message);
                }
            } else if (!correctionEnabled || blankProgramFields) {
                // 첨삭 OFF → correction_schedules의 연장도 해제 (행이 있을 때만 갱신, 신규 insert 안 함)
                try {
                    const userId = updatedApp.user_id || currentManageApp.user_id;
                    if (userId) {
                        await fetch(`${SUPABASE_URL}/rest/v1/correction_schedules?user_id=eq.${userId}`, {
                            method: 'PATCH',
                            headers: {
                                'apikey': SUPABASE_ANON_KEY,
                                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({ extension_enabled: false, extension_start_date: null, extension_end_date: null })
                        });
                    }
                } catch (e) {
                    console.warn('연장 해제(correction_schedules) 실패:', e);
                }
            }

            // 알림톡: silent 모드가 아닐 때만 발송. 내챌이 환불·중도포기된 학생에게는 보내지 않는다(환불 뒤 습관적 저장으로 '분석 수정 안내'가 나가는 것 방지, 계획서 S9)
            let alimTalkNotice = '';
            if (mode === 'silent') {
                alimTalkNotice = '\n\n🔇 알림톡은 발송되지 않았습니다.';
            } else if (getActiveStop(currentManageApp, 'challenge')) {
                alimTalkNotice = '\n\n🔇 환불·중도포기 처리된 학생이라 알림톡은 발송되지 않았습니다.';
            } else {
                // 최초 저장 vs 수정 저장 분기
                // analysis_first_saved_at가 이미 있었으면 = 이전에 공개한 적 있음 = 수정
                // 조건부승인/거부는 '개별분석 등록 안내(50226 — 확인 필요)' 템플릿으로 발송.
                // 단 수정 재발송(isUpdate)일 땐 기존 '수정 안내'를 우선한다.
                const isUpdate = !!currentManageApp.analysis_first_saved_at;
                const savedStatus = formData.get('analysis_status');
                const isConditionalOrReject = savedStatus === '조건부승인' || savedStatus === '거부';
                const alimTalkType = isUpdate
                    ? 'analysis_updated'
                    : isConditionalOrReject
                        ? 'analysis_registered'
                        : (isIncentive ? 'incentive_analysis_complete' : 'analysis_complete');
                try {
                    await sendKakaoAlimTalk(alimTalkType, {
                        name: updatedApp.name || currentManageApp.name,
                        phone: updatedApp.phone || currentManageApp.phone,
                        app_id: updatedApp.id || currentManageApp.id
                    });
                } catch (e) { console.warn('알림톡 발송 실패:', e); }

                alimTalkNotice = isUpdate
                    ? '\n\n📢 개별분석 수정 알림톡이 발송되었습니다.'
                    : isConditionalOrReject
                        ? '\n\n📢 개별분석 등록 안내 알림톡(확인 필요 안내)이 발송되었습니다.'
                        : (isIncentive ? `\n\n📢 무료 분석 알림톡을 보냈어요. 동의 기한 ${agreeWindowLabel(agreeBaseHours(Object.assign({}, currentManageApp, updateData)))} (${_formatKstShort(agreeDeadline(Object.assign({}, currentManageApp, updateData)))}까지)` : '');
            }
            // '다시'일 때: 유형이 실제로 바뀌었으면 유형 한 줄 + 새 기한, 아니면 새 기한만
            const typeActuallyChanged = clockAction === 'again' && (currentManageApp.is_incentive_applicant === true) !== isIncentive;
            const typeChangeNotice = clockAction === 'again'
                ? '\n\n🔁 ' + (typeActuallyChanged ? '학생 유형: ' + (isIncentive ? '무료 분석' : '수강 희망') + ' · ' : '')
                    + `동의 기한 ${_formatKstShort(agreeDeadline(Object.assign({}, currentManageApp, updateData)))}까지로 다시 시작`
                : '';
            alert('✅ 개별분석이 저장되었습니다!' + alimTalkNotice + typeChangeNotice);

            // 앱 데이터 업데이트
            currentManageApp = updatedApp;

            // 탭 새로고침
            loadModalTab('analysis');
        } else {
            alert('❌ 저장에 실패했습니다.');
        }
    } catch (error) {
        console.error('Save analysis error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// ===== 예약 발송: 헬퍼 + UI =====

// timestamptz/ISO 문자열을 KST 가독 포맷으로 변환
function formatScheduledAtKst(value) {
    if (!value) return '-';
    const d = (value instanceof Date) ? value : new Date(value);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: 'long', day: 'numeric',
        weekday: 'short',
        hour: '2-digit', minute: '2-digit', hour12: false
    });
}

// 예약 발송 모달 열기 (최초 저장 시 사용)
function openScheduleModal() {
    // 폼 유효성 사전 체크 — 사용자가 필수 항목을 비운 채로 예약 누르는 것 방지
    const form = document.getElementById('modalAnalysisForm');
    if (!form) return;
    if (!_requireStudentType()) return;
    if (_currentClockAction() === 'again') {
        alert('유형이나 기한을 바꾼 경우에는 예약발송을 쓸 수 없어요.\n즉시발송이나 조용히수정으로 저장해주세요.');
        return;
    }
    if (!form.reportValidity()) return;

    showScheduleModal({
        title: '🕐 예약 발송 시각 설정',
        subtitle: '입력하신 분석 내용은 아래 시각에 학생에게 공개되며 알림톡이 발송됩니다.',
        defaultIso: defaultScheduleIso(),
        confirmLabel: '예약 저장',
        onConfirm: (iso) => {
            // 폼 submit 으로 트리거 (saveModalAnalysis가 실행됨)
            window._scheduledMode = 'scheduled';
            window._scheduledAtIso = iso;
            form.requestSubmit();
        }
    });
}

// 예약 시각 변경 모달 (예약 대기 중인 항목)
function openChangeScheduleModal() {
    if (!currentManageApp || !currentManageApp.analysis_alimtalk_scheduled_at) return;
    showScheduleModal({
        title: '📅 예약 시각 변경',
        subtitle: `현재 예약: ${formatScheduledAtKst(currentManageApp.analysis_alimtalk_scheduled_at)}`,
        defaultIso: currentManageApp.analysis_alimtalk_scheduled_at,
        confirmLabel: '변경 저장',
        onConfirm: async (iso) => {
            try {
                const updated = await supabaseAPI.patch('applications', currentManageApp.id, {
                    analysis_alimtalk_scheduled_at: iso
                });
                if (!updated) { alert('❌ 변경에 실패했습니다.'); return; }
                currentManageApp = updated;
                alert(`✅ 예약 시각이 변경되었습니다.\n\n🕐 ${formatScheduledAtKst(iso)}`);
                closeScheduleModal();
                loadModalTab('analysis');
            } catch (e) {
                console.error('Change schedule error:', e);
                alert('❌ 변경 중 오류가 발생했습니다.\n\n' + (e.message || ''));
            }
        }
    });
}

// 예약 취소
async function cancelScheduledRelease() {
    if (!currentManageApp || !currentManageApp.analysis_alimtalk_scheduled_at) return;
    if (!confirm('예약 발송을 취소하시겠습니까?\n\n작성하신 수정본은 그대로 보존되며,\n다시 [즉시 발송] 또는 [예약 발송]을 선택하실 수 있습니다.\n\n학생에게는 아무런 영향이 없습니다.')) return;

    try {
        // 예약 시각만 해제한다. 수정본(pending 컬럼)은 절대 지우지 않는다.
        // (정식 컬럼은 비어있는 상태이므로 학생에게는 여전히 공개되지 않는다.)
        const updated = await supabaseAPI.patch('applications', currentManageApp.id, {
            analysis_alimtalk_scheduled_at: null
        });
        if (!updated) { alert('❌ 취소에 실패했습니다.'); return; }
        currentManageApp = updated;
        alert('✅ 예약이 취소되었습니다.\n\n작성하신 수정본은 폼에 그대로 보존되어 있으니,\n다시 [즉시 발송] 또는 [예약 발송]을 선택해주세요.');
        loadModalTab('analysis');
    } catch (e) {
        console.error('Cancel schedule error:', e);
        alert('❌ 취소 중 오류가 발생했습니다.\n\n' + (e.message || ''));
    }
}

// 기본 예약 시각: 다음 정시 (예: 14:23 → 15:00). 30분 이내면 다다음 정시.
function defaultScheduleIso() {
    const d = new Date();
    d.setMinutes(0, 0, 0);
    d.setHours(d.getHours() + ((new Date().getMinutes() < 30) ? 1 : 2));
    return d.toISOString();
}

// ISO → datetime-local 입력값 형식 (YYYY-MM-DDTHH:mm, KST 기준)
function isoToDatetimeLocalKst(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    // KST 기준 컴포넌트 추출
    const kst = new Date(d.getTime() + (9 * 60 - d.getTimezoneOffset()) * 60 * 1000);
    const yy = kst.getUTCFullYear();
    const mm = String(kst.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(kst.getUTCDate()).padStart(2, '0');
    const hh = String(kst.getUTCHours()).padStart(2, '0');
    const mi = String(kst.getUTCMinutes()).padStart(2, '0');
    return `${yy}-${mm}-${dd}T${hh}:${mi}`;
}

// datetime-local 값 (KST 기준 wall time) → ISO 문자열
function datetimeLocalKstToIso(localStr) {
    if (!localStr) return null;
    // localStr 예: "2026-04-30T14:00" (KST 의도)
    // KST = UTC+9 이므로 9시간 빼서 UTC로 만든 다음 ISO
    const [datePart, timePart] = localStr.split('T');
    const [y, m, dd] = datePart.split('-').map(Number);
    const [hh, mi] = timePart.split(':').map(Number);
    const utcMs = Date.UTC(y, m - 1, dd, hh - 9, mi, 0, 0);
    return new Date(utcMs).toISOString();
}

// 예약 시각 선택 모달 (공통)
function showScheduleModal({ title, subtitle, defaultIso, confirmLabel, onConfirm }) {
    closeScheduleModal(); // 기존 인스턴스 제거

    const overlay = document.createElement('div');
    overlay.id = 'scheduleModalOverlay';
    overlay.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 20px;';

    const minLocal = isoToDatetimeLocalKst(new Date(Date.now() + 60 * 1000).toISOString()); // 최소: 1분 후
    const defaultLocal = isoToDatetimeLocalKst(defaultIso);

    overlay.innerHTML = `
        <div style="background: white; border-radius: 16px; padding: 28px; max-width: 460px; width: 100%; box-shadow: 0 20px 50px rgba(0,0,0,0.3);">
            <div style="font-size: 18px; font-weight: 700; color: #1e293b; margin-bottom: 8px;">${title}</div>
            <div style="font-size: 13px; color: #64748b; line-height: 1.6; margin-bottom: 20px;">${subtitle}</div>
            <label style="display: block; font-size: 13px; font-weight: 600; color: #475569; margin-bottom: 8px;">발송 시각 (KST)</label>
            <input type="datetime-local" id="scheduleAtInput"
                   value="${defaultLocal}"
                   min="${minLocal}"
                   style="width: 100%; padding: 12px 14px; border: 2px solid #e2e8f0; border-radius: 10px; font-size: 15px; font-family: inherit;">
            <div style="font-size: 12px; color: #94a3b8; margin-top: 8px; line-height: 1.6;">
                ⓘ 매분 단위로 cron이 체크하므로 실제 발송은 지정 시각의 ±1분 이내에 처리됩니다.<br>
                ⓘ 한국 표준시(KST) 기준입니다.
            </div>
            <div style="display: flex; justify-content: flex-end; gap: 8px; margin-top: 24px;">
                <button type="button" class="btn-secondary" onclick="closeScheduleModal()">취소</button>
                <button type="button" id="scheduleConfirmBtn"
                        style="padding: 10px 20px; background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: white; border: none; border-radius: 8px; font-weight: 600; cursor: pointer;">
                    <i class="fas fa-check"></i> ${confirmLabel}
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    // 외부 영역 클릭 시 닫기
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeScheduleModal();
    });

    document.getElementById('scheduleConfirmBtn').addEventListener('click', () => {
        const input = document.getElementById('scheduleAtInput');
        const localStr = input.value;
        if (!localStr) {
            alert('발송 시각을 선택해주세요.');
            return;
        }
        const iso = datetimeLocalKstToIso(localStr);
        if (!iso) { alert('유효한 시각을 선택해주세요.'); return; }
        // 과거 시각 방지
        if (new Date(iso).getTime() <= Date.now()) {
            alert('현재 이후의 시각을 선택해주세요.');
            return;
        }
        // 모달은 onConfirm 안에서 닫는 게 자연스러움(에러 시 유지). 여기선 일단 닫기.
        closeScheduleModal();
        onConfirm(iso);
    });
}

function closeScheduleModal() {
    const el = document.getElementById('scheduleModalOverlay');
    if (el) el.remove();
}

// 미리보기 함수
function previewAnalysis(appId) {
    if (!appId) {
        alert('⚠️ 애플리케이션 ID를 찾을 수 없습니다.');
        return;
    }
    
    console.log('Opening preview for application:', appId);
    
    // 현재 페이지의 base URL을 기준으로 상대 경로 생성
    const baseUrl = window.location.origin + window.location.pathname.replace(/\/[^/]*$/, '');
    // 실제 학생 화면(신청서 상세 STEP 2)을 연다. 관리자는 모든 신청서를 볼 수 있다.
    const previewUrl = `${baseUrl}/application-detail.html?id=${appId}#step2`;
    
    console.log('Preview URL:', previewUrl);
    
    window.open(previewUrl, '_blank');
}

// 수정하기 함수 (폼을 수정 가능하게)
function editAnalysis() {
    // 정지·재개·취소 버튼은 수정 모드에서만(연장 적용과 같은 즉시 적용 액션). 블록만 다시 그린다.
    _analysisEditing = true;
    _rerenderPauseBlocks();

    // 모든 input, select, textarea를 활성화
    const form = document.getElementById('modalAnalysisForm');
    if (form) {
        // 일반 input, select, textarea 활성화
        const inputs = form.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]), select, textarea');
        inputs.forEach(input => {
            input.removeAttribute('readonly');
            input.removeAttribute('disabled');
        });

        // 수정 모드 진입 시 'AI 피드백 재생성' 노출
        const rw = document.getElementById('regenWrap');
        if (rw) rw.style.display = 'block';
        
        // 라디오 버튼 활성화
        const radios = form.querySelectorAll('input[type="radio"]');
        radios.forEach(radio => {
            radio.removeAttribute('disabled');
        });

        // 학습방식/프로그램 세그먼트 / 추가옵션 토글 컨테이너 클릭 차단 해제 (커스텀 컨트롤)
        ['modeSegmentWrap', 'regularProgramType', 'optionToggles'].forEach(id => {
            const c = document.getElementById(id);
            if (c) {
                c.style.pointerEvents = 'auto';
                c.style.opacity = '1';
            }
        });

        // 결과 선택 컨테이너 활성화
        const statusContainer = document.getElementById('statusOptionsContainer');
        if (statusContainer) {
            statusContainer.style.pointerEvents = 'auto';
            statusContainer.style.opacity = '1';
            
            // label에 cursor: pointer 추가
            const labels = statusContainer.querySelectorAll('label');
            labels.forEach(label => {
                label.style.cursor = 'pointer';
            });
            
            // 결과 선택 옵션에 클릭 이벤트 추가
            document.querySelectorAll('.status-option').forEach(option => {
                option.addEventListener('click', function(e) {
                    const value = this.getAttribute('data-value');
                    selectStatus(value, e);
                });
            });
        }
        
        // 저장 버튼 활성화
        const saveBtn = document.getElementById('saveAnalysisBtn');
        if (saveBtn) {
            saveBtn.removeAttribute('disabled');
            saveBtn.style.opacity = '1';
            saveBtn.style.cursor = 'pointer';
        }
        
        // 예약 저장 버튼 활성화
        const scheduleBtn = document.getElementById('scheduleAnalysisBtn');
        if (scheduleBtn) {
            scheduleBtn.removeAttribute('disabled');
            scheduleBtn.style.opacity = '1';
            scheduleBtn.style.cursor = 'pointer';
        }
        
        // 조용히수정 버튼 활성화
        const silentBtn = document.getElementById('silentSaveBtn');
        if (silentBtn) {
            silentBtn.removeAttribute('disabled');
            silentBtn.style.opacity = '1';
            silentBtn.style.cursor = 'pointer';
        }
        
        // 수정하기 버튼 숨기기
        const editBtn = document.getElementById('editAnalysisBtn');
        if (editBtn) {
            editBtn.style.display = 'none';
        }

        // 현재 저장된 상태가 '거부'·'조건부승인'이면 프로그램/일정/가격 섹션은 비활성화 유지
        const currentStatus = document.querySelector('#statusOptionsContainer input[type="radio"]:checked')?.value;
        if (currentStatus === '거부' || currentStatus === '조건부승인') {
            setRejectionUIState(true);
        }

        // 학생 유형·동의 기한 칸은 맨 끝에서 맞춘다(위에서 라디오 전체 해제·예약 버튼 다시 켬·결과 칸 잠금을 한 뒤라야
        // 잠긴 학생·다시 신청·수강 희망 24 고정·'다시'일 때 예약 막기가 덮어써지지 않는다)
        _applyTypeWindowState();
        // 픽스데이 스위치·할인 칸 잠금도 같은 이유로 맨 끝(위에서 모든 칸의 readonly를 풀었다)
        _applyPriceState();

        alert('💡 수정 모드로 전환되었습니다. 내용을 수정한 후 저장 버튼을 눌러주세요.');
    }
}

// ===== 계약 & 입금 탭 =====
async function loadModalContractTab(app) {
    const container = document.getElementById('modalTabContract');
    
    // 사이트 설정 불러오기
    const settings = await getSiteSettings();
    const accountInfo = settings 
        ? `${settings.bank_name} ${settings.account_number} (${settings.account_holder})`
        : '국민은행 123-456-789012 (김민서)';
    
    let html = '';
    
    // 학생이 개별분석에 동의하지 않았으면
    if (!app.student_agreed_at) {
        html = `
            <div style="background: #ffffff; border-radius: 16px; padding: 24px; display: flex; align-items: center; gap: 14px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="width: 44px; height: 44px; border-radius: 12px; background: #eef1f5; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <i class="fas fa-lock" style="font-size: 16px; color: #64748b;"></i>
                </div>
                <div>
                    <div style="font-weight: 600; font-size: 15px; color: #1e293b; letter-spacing: -0.01em;">학생 동의 대기 중</div>
                    <div style="font-size: 12px; color: #64748b; margin-top: 4px; line-height: 1.6;">
                        학생이 개별분석에 동의한 후 계약서를 발송할 수 있습니다.
                    </div>
                </div>
            </div>
        `;
        container.innerHTML = html;
        return;
    }
    
    // 계약서 발송 섹션
    if (!app.contract_sent) {
        // 계약서 미발송 - 드롭다운 선택
        const contracts = await loadActiveContractsForDropdown();
        
        html += `
            <div style="background: #fdf8ef; border-radius: 16px; padding: 24px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 14px; margin-bottom: 20px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #fbecd2; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-file-signature" style="font-size: 16px; color: #b45309;"></i>
                    </div>
                    <div>
                        <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">계약서 선택 및 발송</div>
                        <div style="font-size: 12px; color: #64748b; margin-top: 3px;">
                            학생이 ${new Date(app.student_agreed_at).toLocaleString('ko-KR')}에 개별분석에 동의했습니다.
                        </div>
                    </div>
                </div>

                <div style="background: #ffffff; padding: 20px 22px; border-radius: 14px;">
                    <label style="font-size: 13px; font-weight: 500; color: #64748b; display: block; margin-bottom: 6px;">
                        발송할 계약서 선택
                    </label>
                    <select id="contractSelectDropdown" style="width: 100%; box-sizing: border-box; padding: 11px 13px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-size: 14px; font-family: inherit; margin-bottom: 14px;">
                        <option value="">계약서를 선택하세요...</option>
                        ${(() => {
                            // 추천 = 학생 동의 때 자동 발송과 같은 규칙(종류 contractTypeForApp + 그 종류의 가장 최근 계약서 1개, E17)
                            const recommended = latestContractOfType(contracts, contractTypeForApp(app));
                            return contracts.map(c => {
                            const typeLabel = contractTypeLabel(c.contract_type);
                            const isRecommend = !!recommended && c.id === recommended.id;
                            return `<option value="${c.id}" ${isRecommend ? 'selected' : ''}>${c.version} [${typeLabel}] - ${escapeHtml(c.title)}${isRecommend ? ' ✓ 추천' : ''}</option>`;
                            }).join('');
                        })()}
                    </select>
                    
                    <div style="display: flex; gap: 12px;">
                        <button onclick="previewSelectedContract()" class="btn-secondary" style="flex: 1; white-space: nowrap;">
                            <i class="fas fa-eye"></i> 미리보기
                        </button>
                        <button onclick="sendContractFromModal('${app.id}')" class="btn-primary" style="flex: 1; white-space: nowrap;">
                            <i class="fas fa-paper-plane"></i> 발송하기
                        </button>
                    </div>
                </div>
                
                <div style="font-size: 12px; color: #94a3b8; text-align: center; margin-top: 12px;">
                    💡 발송하면 학생에게 계약서 탭이 활성화되고 24시간 내 동의를 받게 됩니다.
                </div>
            </div>
        `;
    } else {
        // 계약서 발송 완료
        const contractInfo = app.contract_version ? 
            `${app.contract_version} - ${app.contract_title}` : 
            '계약서';
        
        html += `
            <div style="background: #f2f8f4; border-radius: 16px; padding: 24px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 14px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #dcf0e3; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-check" style="font-size: 17px; color: #2f855a;"></i>
                    </div>
                    <div style="flex: 1;">
                        <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">계약서 발송 완료</div>
                        <div style="font-size: 13px; color: #64748b; margin-top: 3px;">
                            ${contractInfo} · ${new Date(app.contract_sent_at).toLocaleString('ko-KR')}
                        </div>
                    </div>
                </div>

                ${app.contract_agreed ? `
                    <div style="background: #ffffff; padding: 16px 18px; border-radius: 12px; margin-top: 20px;">
                        <div style="font-weight: 600; font-size: 14px; color: #1e293b;">
                            <i class="fas fa-check-double" style="color: #2f855a; margin-right: 6px; font-size: 12px;"></i>
                            학생이 ${new Date(app.contract_agreed_at).toLocaleString('ko-KR')}에 계약에 동의했습니다.
                        </div>
                    </div>

                    <div style="display: flex; gap: 8px; margin-top: 12px;">
                        <button onclick="previewSentContract('${app.id}')"
                                style="flex: 1; padding: 11px; background: #ffffff; color: #475569; border: none; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit;">
                            <i class="fas fa-eye" style="font-size: 11px;"></i> 미리보기
                        </button>
                        <button onclick="changeContractAfterAgreed('${app.id}')"
                                style="flex: 1; padding: 11px; background: #fbeae6; color: #a53b22; border: none; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit;">
                            <i class="fas fa-lock" style="font-size: 11px;"></i> 계약서 변경
                        </button>
                    </div>
                ` : `
                    <div style="background: #ffffff; padding: 16px 18px; border-radius: 12px; margin-top: 20px;">
                        <div style="font-weight: 600; font-size: 14px; color: #1e293b;">
                            <i class="fas fa-clock" style="color: #b45309; margin-right: 6px; font-size: 12px;"></i>
                            학생의 계약 동의를 기다리는 중입니다.
                        </div>
                    </div>

                    <div style="display: flex; gap: 8px; margin-top: 12px;">
                        <button onclick="previewSentContract('${app.id}')"
                                style="flex: 1; padding: 11px; background: #ffffff; color: #475569; border: none; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit;">
                            <i class="fas fa-eye" style="font-size: 11px;"></i> 미리보기
                        </button>
                        <button onclick="changeContractBeforeAgreed('${app.id}')"
                                style="flex: 1; padding: 11px; background: #ebe6f4; color: #4c1d95; border: none; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit;">
                            <i class="fas fa-exchange-alt" style="font-size: 11px;"></i> 다른 계약서로 변경
                        </button>
                    </div>

                    <!-- 계약서 기한 유예 관리 -->
                    ${(() => {
                        const contractDeadlineInfo = getContractDeadlineInfo(app);
                        return `
                    <div style="background: #ffffff; padding: 20px 22px; border-radius: 14px; margin-top: 12px;">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px;">
                            <h4 style="font-size: 14px; font-weight: 600; color: #1e293b; margin: 0;">
                                <i class="fas fa-calendar-plus" style="color: #94a3b8; margin-right: 6px; font-size: 12px;"></i>계약서 기한 유예
                            </h4>
                            <span style="font-size: 11px; padding: 4px 10px; border-radius: 999px; font-weight: 600;
                                ${app.contract_deadline_override
                                    ? 'background: #ede9f5; color: #5b21b6;'
                                    : 'background: #eef1f5; color: #94a3b8;'}">
                                ${app.contract_deadline_override ? '유예 적용 중' : '기본 (24시간)'}
                            </span>
                        </div>
                        <div style="font-size: 13px; color: #64748b; margin-bottom: 14px; line-height: 1.6;">
                            현재 계약서 동의 기한: <strong style="color: #1e293b;">${contractDeadlineInfo.label}</strong><br/>
                            <span style="font-size: 12px; color: #94a3b8;">
                                ${app.contract_deadline_override
                                    ? '관리자가 유예 설정한 기한입니다.'
                                    : '계약서 발송 시각 + 24시간 자동 계산입니다.'}
                            </span>
                        </div>
                        <div style="display: flex; gap: 8px; align-items: flex-end;">
                            <div style="flex: 1;">
                                <label style="display: block; font-size: 12px; color: #64748b; margin-bottom: 5px;">유예 기한 지정 (KST)</label>
                                <input type="datetime-local" id="contractDeadlineInput"
                                       value="${contractDeadlineInfo.inputValue}"
                                       style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #eef1f5; outline: none; font-size: 14px; font-family: inherit;">
                            </div>
                            <button type="button" onclick="saveContractDeadlineOverride('${app.id}')"
                                    style="padding: 10px 16px; background: #ebe6f4; color: #4c1d95; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; white-space: nowrap;">
                                <i class="fas fa-save" style="font-size: 11px;"></i> 저장
                            </button>
                            ${app.contract_deadline_override ? `
                            <button type="button" onclick="clearContractDeadlineOverride('${app.id}')"
                                    style="padding: 10px 16px; background: #fbeae6; color: #a53b22; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; white-space: nowrap;">
                                <i class="fas fa-undo" style="font-size: 11px;"></i> 초기화
                            </button>
                            ` : ''}
                        </div>
                        <div style="font-size: 11px; color: #94a3b8; margin-top: 10px; line-height: 1.7;">
                            💡 학생이 계약서 동의 기한 연장을 요청한 경우, 유예 날짜를 지정하세요.<br/>
                            💡 저장하면 학생에게 기한 연장 안내 알림톡이 발송됩니다.<br/>
                            💡 초기화하면 기본 24시간 로직으로 돌아갑니다.
                        </div>
                    </div>
                        `;
                    })()}
                `}
            </div>
        `;
    }
    
    // 입금 확인 섹션
    if (app.contract_agreed) {
        // 입금 기한 계산 (override 우선, 없으면 contract_agreed_at + 24시간)
        const depositDeadlineInfo = getDepositDeadlineInfo(app);

        if (!app.deposit_confirmed_by_admin) {
            html += `
                <div style="background: #fdf8ef; border-radius: 16px; padding: 24px; margin-top: 20px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                    <div style="display: flex; align-items: center; gap: 14px; margin-bottom: 20px;">
                        <div style="width: 44px; height: 44px; border-radius: 12px; background: #fbecd2; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                            <i class="fas fa-bell" style="font-size: 16px; color: #b45309;"></i>
                        </div>
                        <div>
                            <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">입금 확인</div>
                            <div style="font-size: 12px; color: #64748b; margin-top: 3px; line-height: 1.6;">
                                계약 동의 후 입금 진행 중입니다. 은행 입금이 확인되면 아래에서 처리해주세요.
                            </div>
                        </div>
                    </div>

                    <!-- 입금 정보 -->
                    <div style="background: #ffffff; padding: 18px 20px; border-radius: 12px; margin-bottom: 12px;">
                        <h4 style="font-size: 12px; font-weight: 600; color: #94a3b8; margin: 0 0 10px 0; letter-spacing: 0.02em;">입금 정보</h4>
                        <table style="width: 100%; font-size: 14px;">
                            <tr>
                                <td style="padding: 7px 0; color: #64748b;">계좌번호</td>
                                <td style="padding: 7px 0; text-align: right; font-weight: 600; color: #1e293b;">${accountInfo}</td>
                            </tr>
                            <tr>
                                <td style="padding: 7px 0; color: #64748b;">입금 금액</td>
                                <td style="padding: 7px 0; text-align: right; font-weight: 700; font-size: 18px; letter-spacing: -0.02em; color: #7c68a8;">${(app.final_price || 0).toLocaleString()}원</td>
                            </tr>
                        </table>
                    </div>

                    <!-- 입금 기한 관리 -->
                    <div style="background: #f6f8fa; padding: 18px 20px; border-radius: 12px; margin-bottom: 12px;">
                        <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px;">
                            <h4 style="font-size: 14px; font-weight: 600; color: #1e293b; margin: 0;">
                                <i class="fas fa-calendar-check" style="color: #94a3b8; margin-right: 6px; font-size: 12px;"></i>입금 기한 관리
                            </h4>
                            <span style="font-size: 11px; padding: 4px 10px; border-radius: 999px; font-weight: 600;
                                ${app.deposit_deadline_override
                                    ? 'background: #ede9f5; color: #5b21b6;'
                                    : 'background: #eef1f5; color: #94a3b8;'}">
                                ${app.deposit_deadline_override ? '관리자 지정' : '기본 (24시간)'}
                            </span>
                        </div>
                        <div style="font-size: 13px; color: #64748b; margin-bottom: 14px; line-height: 1.6;">
                            현재 입금 기한: <strong style="color: #1e293b;">${depositDeadlineInfo.label}</strong><br/>
                            <span style="font-size: 12px; color: #94a3b8;">
                                ${app.deposit_deadline_override
                                    ? '관리자가 직접 지정한 기한입니다.'
                                    : '계약 동의 시각 + 24시간 자동 계산입니다.'}
                            </span>
                        </div>
                        <div style="display: flex; gap: 8px; align-items: flex-end;">
                            <div style="flex: 1;">
                                <label style="display: block; font-size: 12px; color: #64748b; margin-bottom: 5px;">입금 기한 지정 (KST)</label>
                                <input type="datetime-local" id="depositDeadlineInput"
                                       value="${depositDeadlineInfo.inputValue}"
                                       style="width: 100%; box-sizing: border-box; padding: 10px 12px; border: none; border-radius: 8px; background: #ffffff; outline: none; font-size: 14px; font-family: inherit;">
                            </div>
                            <button type="button" onclick="saveDepositDeadlineOverride('${app.id}')"
                                    style="padding: 10px 16px; background: #ebe6f4; color: #4c1d95; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; white-space: nowrap;">
                                <i class="fas fa-save" style="font-size: 11px;"></i> 저장
                            </button>
                            ${app.deposit_deadline_override ? `
                            <button type="button" onclick="clearDepositDeadlineOverride('${app.id}')"
                                    style="padding: 10px 16px; background: #fbeae6; color: #a53b22; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: inherit; white-space: nowrap;">
                                <i class="fas fa-undo" style="font-size: 11px;"></i> 초기화
                            </button>
                            ` : ''}
                        </div>
                        <div style="font-size: 11px; color: #94a3b8; margin-top: 10px; line-height: 1.7;">
                            💡 시작일이 먼 학생에게 입금 기한을 넉넉하게 지정할 수 있습니다.<br/>
                            💡 초기화하면 기본 24시간 로직으로 돌아갑니다.
                        </div>
                    </div>

                    <!-- 입금 확인 처리 -->
                    <div style="background: #ffffff; padding: 20px 22px; border-radius: 14px;">
                        <div style="margin-bottom: 16px;">
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">입금자명</label>
                            <input type="text" id="modalDepositorName" value="${app.depositor_name || app.name}"
                                   style="width: 100%; box-sizing: border-box; padding: 12px 13px; border: none; border-radius: 8px; background: #f4f6f9; outline: none; font-size: 15px; font-family: inherit;">
                            <p style="font-size: 12px; color: #94a3b8; margin: 6px 0 0 0;">
                                💡 기본값은 신청자 이름이에요. 다른 분 명의로 입금됐으면 고친 뒤 확인을 눌러주세요.
                            </p>
                        </div>
                        <div style="margin-bottom: 18px;">
                            <label style="font-size: 13px; color: #64748b; display: block; margin-bottom: 6px;">입금 금액 확인</label>
                            <input type="number" id="modalDepositAmount" value="${app.final_price || 0}"
                                   style="width: 100%; box-sizing: border-box; padding: 12px 13px; border: none; border-radius: 8px; background: #f4f6f9; outline: none; font-size: 15px; font-family: inherit;">
                        </div>
                        <button onclick="confirmDepositFromModal('${app.id}')"
                                style="width: 100%; padding: 14px; background: linear-gradient(135deg, #9480c5 0%, #7c68a8 100%);
                                       color: white; border: none; border-radius: 10px; font-size: 15px; font-weight: 600;
                                       cursor: pointer; font-family: inherit; transition: 0.15s; box-shadow: 0 4px 16px rgba(25, 28, 29, 0.06);"
                                onmouseover="this.style.transform='translateY(-1px)';"
                                onmouseout="this.style.transform='none';">
                            <i class="fas fa-check-circle" style="margin-right: 7px; font-size: 13px;"></i> 입금 확인 완료
                        </button>
                    </div>
                </div>
            `;
        } else {
            html += `
                <div style="background: #f2f8f4; border-radius: 16px; padding: 24px; margin-top: 20px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                    <div style="display: flex; align-items: center; gap: 14px;">
                        <div style="width: 44px; height: 44px; border-radius: 12px; background: #dcf0e3; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                            <i class="fas fa-check" style="font-size: 17px; color: #2f855a;"></i>
                        </div>
                        <div>
                            <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">입금 확인 완료</div>
                            <div style="font-size: 13px; color: #64748b; margin-top: 3px;">
                                ${new Date(app.deposit_confirmed_by_admin_at).toLocaleString('ko-KR')}
                            </div>
                        </div>
                    </div>
                    <div style="background: #ffffff; padding: 16px 18px; border-radius: 12px; margin-top: 20px;">
                        <table style="width: 100%; font-size: 14px;">
                            <tr>
                                <td style="padding: 7px 0; color: #64748b;">입금자명</td>
                                <td style="padding: 7px 0; text-align: right; font-weight: 600; color: #1e293b;">${app.depositor_name || app.name}</td>
                            </tr>
                            <tr>
                                <td style="padding: 7px 0; color: #64748b;">확인 금액</td>
                                <td style="padding: 7px 0; text-align: right; font-weight: 600; color: #1e293b;">${(app.final_price || 0).toLocaleString()}원</td>
                            </tr>
                        </table>
                    </div>
                </div>
            `;
        }
    }
    
    container.innerHTML = html;
}

// 활성 계약서 목록 로드 (드롭다운용)
async function loadActiveContractsForDropdown() {
    try {
        const result = await supabaseAPI.query('contracts', { 'is_active': 'eq.true', 'limit': '100' });
        return result || [];
    } catch (error) {
        console.error('Failed to load contracts:', error);
        return [];
    }
}

// 선택한 계약서 미리보기
async function previewSelectedContract() {
    const selectId = document.getElementById('contractSelectDropdown').value;
    if (!selectId) {
        alert('미리볼 계약서를 선택해주세요.');
        return;
    }
    
    try {
        const contract = await supabaseAPI.getById('contracts', selectId);
        
        if (contract) {
            // 샘플 데이터로 미리보기
            const sampleData = getContractSampleData(contract.contract_type);
            const parsedHTML = parseContractTemplate(contract.content, sampleData);
            
            // 모달 표시
            const previewModal = document.createElement('div');
            previewModal.id = 'tempPreviewModal';
            previewModal.style.cssText = 'position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 99999; overflow-y: auto;';
            previewModal.innerHTML = `
                <div style="max-width: 900px; margin: 40px auto; background: white; border-radius: 16px; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">
                    <div style="padding: 24px; border-bottom: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center;">
                        <h2 style="font-size: 20px; font-weight: 700; margin: 0;">
                            <i class="fas fa-eye"></i> ${contract.version} - ${escapeHtml(contract.title)}
                        </h2>
                        <button onclick="this.closest('#tempPreviewModal').remove()" style="background: none; border: none; font-size: 24px; color: #64748b; cursor: pointer;">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                    <div style="padding: 40px; max-height: 70vh; overflow-y: auto;">
                        ${getContractStyles()}
                        <div class="contract-content">
                            <div style="margin-bottom: 16px; padding: 12px; background: #f0f9ff; border-left: 4px solid #3b82f6;">
                                <p style="font-size: 13px; color: #1e40af; margin: 0;">
                                    <i class="fas fa-info-circle"></i> 샘플 데이터로 미리보기
                                </p>
                            </div>
                            ${parsedHTML}
                        </div>
                    </div>
                </div>
            `;
            document.body.appendChild(previewModal);
            setTimeout(() => { if (typeof fixContractInputOverflow === 'function') fixContractInputOverflow(); }, 50);
        }
    } catch (error) {
        console.error('Preview error:', error);
        alert('미리보기에 실패했습니다.');
    }
}

// 발송된 계약서 미리보기
async function previewSentContract(appId) {
    const app = currentManageApp;
    
    if (!app.contract_snapshot) {
        alert('계약서 내용이 없습니다.');
        return;
    }
    
    // 학생 데이터
    const programLabel = app.correction_enabled 
        ? `${app.assigned_program} + 스라첨삭` 
        : app.assigned_program;
    const studentData = {
        name: app.name,
        email: app.email,
        phone: app.phone,
        assigned_program: programLabel,
        schedule_start: app.schedule_start,
        schedule_end: app.schedule_end,
        final_price: (app.final_price || 0).toLocaleString(),
        contract_date: new Date().toLocaleDateString('ko-KR')
    };
    
    if (typeof attachPrevContract === 'function') await attachPrevContract(app.contract_snapshot, app, studentData);   // 재시작: 수강1 계약서 상자
    const parsedHTML = parseContractTemplate(app.contract_snapshot, studentData);
    
    // 모달 표시
    const previewModal = document.createElement('div');
    previewModal.id = 'tempPreviewModal';
    previewModal.style.cssText = 'position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); z-index: 99999; overflow-y: auto;';
    previewModal.innerHTML = `
        <div style="max-width: 900px; margin: 40px auto; background: white; border-radius: 16px; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">
            <div style="padding: 24px; border-bottom: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center;">
                <h2 style="font-size: 20px; font-weight: 700; margin: 0;">
                    <i class="fas fa-eye"></i> ${app.contract_version} - ${escapeHtml(app.contract_title)}
                </h2>
                <button onclick="this.closest('#tempPreviewModal').remove()" style="background: none; border: none; font-size: 24px; color: #64748b; cursor: pointer;">
                    <i class="fas fa-times"></i>
                </button>
            </div>
            <div style="padding: 40px; max-height: 70vh; overflow-y: auto;">
                ${getContractStyles()}
                <div class="contract-content">
                    <div style="margin-bottom: 16px; padding: 12px; background: #dcfce7; border-left: 4px solid #22c55e;">
                        <p style="font-size: 13px; color: #166534; margin: 0;">
                            <i class="fas fa-check-circle"></i> 학생에게 발송된 계약서
                        </p>
                    </div>
                    ${parsedHTML}
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(previewModal);
    setTimeout(() => { if (typeof fixContractInputOverflow === 'function') fixContractInputOverflow(); }, 50);
}

// 계약서 변경 (동의 전)
async function changeContractBeforeAgreed(appId) {
    const contracts = await loadActiveContractsForDropdown();
    
    // 변경 모달 생성
    const changeModal = document.createElement('div');
    changeModal.id = 'changeContractModal';
    changeModal.style.cssText = 'position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.7); z-index: 99999; display: flex; align-items: center; justify-content: center;';
    changeModal.innerHTML = `
        <div style="background: white; border-radius: 16px; padding: 32px; max-width: 500px; width: 90%; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">
            <h2 style="font-size: 20px; font-weight: 700; margin: 0 0 8px 0; color: #1e293b;">
                <i class="fas fa-exchange-alt" style="color: #f59e0b;"></i> 계약서 변경
            </h2>
            <p style="font-size: 14px; color: #64748b; margin: 0 0 24px 0;">
                현재: ${currentManageApp.contract_version} - ${currentManageApp.contract_title}
            </p>
            
            <div style="margin-bottom: 24px;">
                <label style="font-size: 14px; font-weight: 600; color: #1e293b; display: block; margin-bottom: 8px;">
                    새 계약서 선택
                </label>
                <select id="newContractSelect" style="width: 100%; padding: 12px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 14px;">
                    <option value="">계약서를 선택하세요...</option>
                    ${contracts.map(c => {
                        const typeLabel = contractTypeLabel(c.contract_type);
                        return `<option value="${c.id}" ${c.id === currentManageApp.contract_template_id ? 'selected' : ''}>
                            ${c.version} [${typeLabel}] - ${escapeHtml(c.title)}
                        </option>`;
                    }).join('')}
                </select>
            </div>
            
            <div style="background: #fef3c7; border-left: 4px solid #f59e0b; padding: 12px; border-radius: 4px; margin-bottom: 24px;">
                <p style="font-size: 13px; color: #92400e; margin: 0; line-height: 1.6;">
                    💡 기존 계약서는 폐기되고 새 계약서로 교체됩니다.<br>
                    학생 화면이 자동으로 갱신됩니다.
                </p>
            </div>
            
            <div style="display: flex; gap: 12px;">
                <button onclick="document.getElementById('changeContractModal').remove()" class="btn-outline" style="flex: 1;">
                    취소
                </button>
                <button onclick="executeContractChange('${appId}', false)" class="btn-primary" style="flex: 1;">
                    <i class="fas fa-check"></i> 변경하기
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(changeModal);
}

// 계약서 변경 (동의 후) ⚠️
async function changeContractAfterAgreed(appId) {
    const contracts = await loadActiveContractsForDropdown();
    
    // 경고 모달 생성
    const changeModal = document.createElement('div');
    changeModal.id = 'changeContractModal';
    changeModal.style.cssText = 'position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.7); z-index: 99999; display: flex; align-items: center; justify-content: center;';
    changeModal.innerHTML = `
        <div style="background: white; border-radius: 16px; padding: 32px; max-width: 500px; width: 90%; box-shadow: 0 20px 60px rgba(0,0,0,0.3);">
            <h2 style="font-size: 20px; font-weight: 700; margin: 0 0 8px 0; color: #dc2626;">
                <i class="fas fa-exclamation-triangle" style="color: #ef4444;"></i> 경고: 계약서 재발송
            </h2>
            <p style="font-size: 14px; color: #64748b; margin: 0 0 16px 0;">
                학생이 이미 계약서에 동의한 상태입니다.
            </p>
            
            <div style="background: #fee2e2; border-left: 4px solid #ef4444; padding: 16px; border-radius: 4px; margin-bottom: 20px;">
                <p style="font-size: 14px; font-weight: 600; color: #991b1b; margin: 0 0 12px 0;">계약서를 변경하면:</p>
                <ul style="margin: 0; padding-left: 20px; font-size: 13px; color: #b91c1c; line-height: 1.8;">
                    <li>기존 계약 동의가 <strong>취소</strong>됩니다</li>
                    <li>STEP 4 (입금) → STEP 3 (계약서)로 <strong>롤백</strong></li>
                    <li>학생이 새 계약서에 <strong>다시 동의</strong>해야 함</li>
                </ul>
            </div>
            
            <div style="margin-bottom: 24px;">
                <label style="font-size: 14px; font-weight: 600; color: #1e293b; display: block; margin-bottom: 8px;">
                    새 계약서 선택
                </label>
                <select id="newContractSelect" style="width: 100%; padding: 12px; border: 1px solid #e2e8f0; border-radius: 8px; font-size: 14px;">
                    <option value="">계약서를 선택하세요...</option>
                    ${contracts.map(c => `
                        <option value="${c.id}">
                            ${c.version} - ${escapeHtml(c.title)}
                        </option>
                    `).join('')}
                </select>
            </div>
            
            <p style="font-size: 14px; font-weight: 600; color: #1e293b; text-align: center; margin-bottom: 16px;">
                정말 변경하시겠습니까?
            </p>
            
            <div style="display: flex; gap: 12px;">
                <button onclick="document.getElementById('changeContractModal').remove()" class="btn-outline" style="flex: 1;">
                    취소
                </button>
                <button onclick="executeContractChange('${appId}', true)" class="btn-primary" 
                        style="flex: 1; background: linear-gradient(135deg, #dc2626 0%, #b91c1c 100%);">
                    <i class="fas fa-exclamation-triangle"></i> 변경하기
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(changeModal);
}

// 계약서 변경 실행
async function executeContractChange(appId, wasAgreed) {
    const newContractId = document.getElementById('newContractSelect').value;
    
    if (!newContractId) {
        alert('변경할 계약서를 선택해주세요.');
        return;
    }
    
    try {
        // 새 계약서 가져오기
        const contract = await supabaseAPI.getById('contracts', newContractId);
        
        if (!contract) {
            alert('계약서를 찾을 수 없습니다.');
            return;
        }
        
        // 확인 메시지
        let confirmMsg = `${contract.version} - ${contract.title}\n\n이 계약서로 변경하시겠습니까?`;
        if (wasAgreed) {
            confirmMsg += '\n\n⚠️ 기존 동의가 취소되고 STEP이 롤백됩니다!';
        }
        
        if (!confirm(confirmMsg)) {
            return;
        }
        
        // 업데이트 데이터 준비
        const updateData = {
            contract_template_id: contract.id,
            contract_version: contract.version,
            contract_title: contract.title,
            contract_snapshot: contract.content,
            contract_sent_at: Date.now()
        };
        
        // 동의 후 변경이면 동의 취소
        if (wasAgreed) {
            updateData.contract_agreed = false;
            updateData.contract_agreed_at = null;
            // current_step은 자동 계산되므로 설정 안 함
        }
        
        // 업데이트
        const updatedApp = await supabaseAPI.patch('applications', appId, updateData);
        
        if (updatedApp) {
            document.getElementById('changeContractModal').remove();
            
            if (wasAgreed) {
                alert(`✅ 계약서가 변경되었습니다!\n\n버전: ${contract.version}\n\n⚠️ 기존 동의가 취소되었습니다.\n학생이 다시 동의해야 합니다.`);
            } else {
                alert(`✅ 계약서가 변경되었습니다!\n\n버전: ${contract.version}`);
            }
            
            currentManageApp = updatedApp;
            loadModalTab('contract');
        } else {
            alert('❌ 변경에 실패했습니다.');
        }
    } catch (error) {
        console.error('Contract change error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// 계약서 발송 (모달에서) - 스냅샷 저장
async function sendContractFromModal(appId) {
    const selectId = document.getElementById('contractSelectDropdown').value;
    
    if (!selectId) {
        alert('발송할 계약서를 선택해주세요.');
        return;
    }
    
    try {
        // 선택한 계약서 가져오기
        const contract = await supabaseAPI.getById('contracts', selectId);
        
        if (!contract) {
            alert('계약서를 찾을 수 없습니다.');
            return;
        }
        
        if (!confirm(`${contract.version} - ${contract.title}\n\n이 계약서를 발송하시겠습니까?\n\n학생에게 계약서가 표시되고 24시간 내에 동의해야 합니다.`)) {
            return;
        }
        
        // 스냅샷 저장
        const updatedApp = await supabaseAPI.patch('applications', appId, {
                contract_sent: true,
                contract_sent_at: Date.now(),
                contract_template_id: contract.id,
                contract_version: contract.version,
                contract_title: contract.title,
                contract_snapshot: contract.content,  // 스냅샷!
                current_step: 3  // STEP 3: 계약서 단계
        });
        
        if (updatedApp) {
            alert(`✅ 계약서가 발송되었습니다!\n\n버전: ${contract.version}\n학생이 24시간 내에 동의해야 합니다.`);
            currentManageApp = updatedApp;
            loadModalTab('contract');
        } else {
            alert('❌ 발송에 실패했습니다.');
        }
    } catch (error) {
        console.error('Send contract error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// 입금 확인 (모달에서)
// ===== 5c: 관리자 입금확인 시 시작일 이동(G-7) — KST, 하루 밀림 없이 =====
// 재개 승인(5b, telegram-notify의 computeResumeStartShift)과 같은 '다가오는 일요일 + 목요일 컷오프' 규칙.
//   - self_paced 이거나 schedule_start 없으면 이동 없음.
//   - newStart = 다가오는 일요일. 그 일요일의 목요일 컷오프 전이면 그 일요일, 지났으면 +7일
//     (= 지금 교재를 실을 수 있는 가장 이른 일요일). getUpcomingSundayStr()·getThursdayCutoffMs() 재사용.
//   - 이동조건 = schedule_start가 KST 오늘보다 과거 OR 학생이 '다음주' 선택.
//     ('이번주'/미선택이고 시작일이 미래면 이동 없음 = 이번주 그대로 시작, 교재만 선발송.)
//   - 실제로 앞으로 미룰 때만(deltaDays>0) 이동. delta<=0(제자리/과거로)이면 이동 없음 — 시작일이 뒤로 당겨지는 사고 방지.
//   - deltaDays만큼 schedule_end·correction_start_date·correction_end_date·extension_start_date·extension_end_date 중 값 있는 것만 함께 이동.
function _kstTodayYmd() {
    const kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000); // KST = UTC+9 (DST 없음)
    const y = kstNow.getUTCFullYear();
    const m = String(kstNow.getUTCMonth() + 1).padStart(2, '0');
    const d = String(kstNow.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}
function _shiftYmd(ymd, days) {
    return ymdAddDays(ymd, days);   // 일정 계산 단일 출처(supabase-config.js)와 같은 UTC 산술
}
// 시작일 이동 계산(순수). 입금 확인과 기한 다시 열기가 같이 쓴다.
//   새 시작일 = 다가오는 일요일(그 주 목요일 컷오프가 지났으면 +7일). 새 시작일이 지금보다 늦을 때만 이동.
//   자기주도이거나 시작일이 없으면 이동 없음. (텔레그램 재개 승인 computeResumeStartShift와 같은 규칙)
function _computeStartShift(app) {
    if (!app || app.self_paced === true) return { moved: false };
    const oldStart = app.schedule_start || null;
    if (!oldStart) return { moved: false };

    const sun = getUpcomingSundayStr();
    const newStart = Date.now() < getThursdayCutoffMs(sun) ? sun : _shiftYmd(sun, 7);

    const dayMs = 24 * 60 * 60 * 1000;
    const deltaDays = Math.round(
        (new Date(newStart + 'T00:00:00Z').getTime() - new Date(oldStart + 'T00:00:00Z').getTime()) / dayMs
    );
    if (deltaDays <= 0) return { moved: false }; // 앞으로 미룰 때만 이동

    const updates = { schedule_start: newStart };
    if (app.schedule_end) updates.schedule_end = _shiftYmd(app.schedule_end, deltaDays);
    if (app.correction_start_date) updates.correction_start_date = _shiftYmd(app.correction_start_date, deltaDays);
    if (app.correction_end_date) updates.correction_end_date = _shiftYmd(app.correction_end_date, deltaDays);
    if (app.extension_start_date) updates.extension_start_date = _shiftYmd(app.extension_start_date, deltaDays);
    if (app.extension_end_date) updates.extension_end_date = _shiftYmd(app.extension_end_date, deltaDays);

    return { moved: true, oldStart, newStart, updates };
}

// 입금 확인 시: 시작일이 이미 지났거나 학생이 '다음주'를 골랐을 때만 이동
function _computeDepositStartShift(app) {
    if (!app || !app.schedule_start) return { moved: false };
    const shouldMove = (app.schedule_start < _kstTodayYmd()) || (app.late_start_choice === '다음주');
    if (!shouldMove) return { moved: false };
    return _computeStartShift(app);
}

async function confirmDepositFromModal(appId) {
    const amount = document.getElementById('modalDepositAmount').value;
    if (!confirm(`${parseInt(amount).toLocaleString()}원 입금을 확인하시겠습니까?`)) {
        return;
    }

    // 5c: 입금 확인 저장 전에 시작일 이동(G-7) 판정 — 이동할 상황이면 관리자에게 되돌리기 가능한 확인.
    // 입금자명: 관리자가 은행 입금 내역·카톡을 보고 고친 값 (비우면 신청자 이름으로 표시)
    const depositorName = (document.getElementById('modalDepositorName')?.value || '').trim();
    const patchBody = {
        deposit_confirmed_by_admin: true,
        deposit_confirmed_by_admin_at: Date.now(),
        depositor_name: depositorName,
        current_step: 5
    };
    const shift = _computeDepositStartShift(currentManageApp);
    if (shift.moved) {
        const ok = confirm(
            `시작일 ${shift.oldStart} → ${shift.newStart} 로 옮기고 입금 확인할까요?\n` +
            `(취소 = 시작일 그대로 두고 입금만 확인)`
        );
        if (ok) {
            Object.assign(patchBody, shift.updates);
        }
    }

    try {
        const updatedApp = await supabaseAPI.patch('applications', appId, patchBody);
        
        if (updatedApp) {
            // 알림톡: 입금 확인 완료
            try {
                await sendKakaoAlimTalk('payment_confirmed', {
                    name: updatedApp.name || currentManageApp.name,
                    phone: updatedApp.phone || currentManageApp.phone,
                    app_id: updatedApp.id || currentManageApp.id
                });
            } catch (e) { console.warn('알림톡 발송 실패:', e); }

            alert('✅ 입금이 확인되었습니다!');
            currentManageApp = updatedApp;
            loadModalTab('contract');
        } else {
            alert('❌ 입금 확인에 실패했습니다.');
        }
    } catch (error) {
        console.error('Confirm deposit error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// ===== 이용방법 & 택배 탭 =====
function loadModalUsageTab(app) {
    const container = document.getElementById('modalTabUsage');
    
    let html = '';
    
    // 입금이 확인되지 않았으면 (잠금 상태 — 회색 면)
    if (!app.deposit_confirmed_by_admin) {
        html = `
            <div style="background: #ffffff; border-radius: 16px; padding: 24px; display: flex; align-items: center; gap: 14px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="width: 44px; height: 44px; border-radius: 12px; background: #eef1f5; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <i class="fas fa-lock" style="font-size: 16px; color: #64748b;"></i>
                </div>
                <div>
                    <div style="font-weight: 600; font-size: 15px; color: #1e293b; letter-spacing: -0.01em;">입금 확인 대기 중</div>
                    <div style="font-size: 12px; color: #64748b; margin-top: 4px; line-height: 1.6;">
                        입금이 확인된 후 이용방법을 전달할 수 있습니다.
                    </div>
                </div>
            </div>
        `;
        container.innerHTML = html;
        return;
    }

    // 이용방법 전달 섹션
    if (!app.guide_sent) {
        // 할 일이 남은 상태 — 연한 주황 면
        html += `
            <div style="background: #fdf8ef; border-radius: 16px; padding: 24px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 14px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #fbecd2; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-rocket" style="font-size: 16px; color: #b45309;"></i>
                    </div>
                    <div>
                        <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">이용방법 전달</div>
                        <div style="font-size: 12px; color: #64748b; margin-top: 3px;">
                            입금이 확인되었습니다. 이제 학생에게 이용방법을 전달하세요.
                        </div>
                    </div>
                </div>

                <button onclick="sendUsageGuideFromModal('${app.id}')"
                        style="width: 100%; margin-top: 20px; padding: 14px; background: linear-gradient(135deg, #9480c5 0%, #7c68a8 100%);
                               color: white; border: none; border-radius: 10px; font-size: 15px; font-weight: 600;
                               cursor: pointer; font-family: inherit; transition: 0.15s;
                               box-shadow: 0 4px 16px rgba(25, 28, 29, 0.06);"
                        onmouseover="this.style.transform='translateY(-1px)';"
                        onmouseout="this.style.transform='none';">
                    <i class="fas fa-paper-plane" style="margin-right: 7px; font-size: 13px;"></i>
                    이용방법 전달하기
                </button>
                <div style="font-size: 12px; color: #94a3b8; text-align: center; margin-top: 12px;">
                    💡 클릭하면 자동으로 STEP 9 (이용방법전달)로 진행됩니다.
                </div>
            </div>
        `;
    } else {
        // 완료 상태 — 연한 초록 면
        html += `
            <div style="background: #f2f8f4; border-radius: 16px; padding: 24px; display: flex; align-items: center; gap: 14px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="width: 44px; height: 44px; border-radius: 12px; background: #dcf0e3; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <i class="fas fa-check" style="font-size: 17px; color: #2f855a;"></i>
                </div>
                <div>
                    <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">이용방법 전달 완료</div>
                    <div style="font-size: 13px; color: #64748b; margin-top: 3px;">
                        ${new Date(app.guide_sent_at).toLocaleString('ko-KR')}
                    </div>
                </div>
            </div>
        `;
    }
    
    container.innerHTML = html;
}

// 이용방법 전달 (모달에서)
async function sendUsageGuideFromModal(appId) {
    if (!confirm('이용방법을 전달하시겠습니까?\n\n학생의 "이용방법" 탭이 활성화됩니다.')) {
        return;
    }
    
    try {
        const updatedApp = await supabaseAPI.patch('applications', appId, {
                guide_sent: true,
                guide_sent_at: Date.now()
                // current_step은 5에서 유지
        });
        
        if (updatedApp) {
            // 알림톡: 이용방법 안내
            try {
                await sendKakaoAlimTalk('guide_uploaded', {
                    name: updatedApp.name || currentManageApp.name,
                    phone: updatedApp.phone || currentManageApp.phone,
                    program: updatedApp.assigned_program || currentManageApp.assigned_program || '',
                    start_date: updatedApp.schedule_start || currentManageApp.schedule_start || '',
                    app_id: updatedApp.id || currentManageApp.id
                });
            } catch (e) { console.warn('알림톡 발송 실패:', e); }

            alert('✅ 이용방법이 전달되었습니다!');
            currentManageApp = updatedApp;
            loadModalTab('usage');
        } else {
            alert('❌ 전달에 실패했습니다.');
        }
    } catch (error) {
        console.error('Send usage guide error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// 택배 발송 완료 (모달에서)
async function markShippingCompletedFromModal(appId) {
    const trackingNumber = document.getElementById('modalTrackingNumber').value;
    
    if (!confirm('택배 발송을 완료 처리하시겠습니까?')) {
        return;
    }
    
    try {
        const updateData = {
            shipping_completed: true,
            shipping_completed_at: Date.now(),
            shipping_courier: 'CJ대한통운'
        };
        
        if (trackingNumber) {
            updateData.shipping_tracking_number = trackingNumber.trim();
        }
        
        const app = await supabaseAPI.patch('applications', appId, updateData);
        
        if (app) {
            // 알림 생성
            await createNotification({
                application_id: appId,
                user_email: app.email,
                type: 'shipping_completed',
                icon: 'fa-shipping-fast',
                message: `실물 교재가 발송되었습니다.${trackingNumber ? ` (운송장: ${trackingNumber})` : ''}`
            });
            
            // 알림톡: 택배 발송 안내
            try {
                await sendKakaoAlimTalk('shipping_sent', {
                    name: app.name || currentManageApp.name,
                    phone: app.phone || currentManageApp.phone,
                    courier: 'CJ대한통운',
                    tracking_number: trackingNumber?.trim() || app.shipping_tracking_number || currentManageApp.shipping_tracking_number || '',
                    app_id: app.id || currentManageApp.id
                });
            } catch (e) { console.warn('알림톡 발송 실패:', e); }

            alert('✅ 택배 발송이 완료 처리되었습니다!');
            currentManageApp = app;
            loadModalTab('shipping'); // usage -> shipping으로 변경
        } else {
            alert('❌ 처리에 실패했습니다.');
        }
    } catch (error) {
        console.error('Mark shipping completed error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// 택배 발송 생략 처리 (해외 거주 등으로 실물 수령이 불가한 경우)
// - 알림톡을 보내지 않는다. 운송장이 없으므로 안내할 내용이 없다.
async function markShippingWaivedFromModal(appId) {
    const reason = document.getElementById('modalWaiveReason')?.value?.trim() || '';

    if (!confirm('택배 발송을 생략 처리하시겠습니까?\n\n실물 택배를 발송하지 않고 이 단계를 완료 처리합니다.\n학생에게 알림톡은 발송되지 않습니다.')) {
        return;
    }

    try {
        const app = await supabaseAPI.patch('applications', appId, {
            shipping_waived: true,
            shipping_waived_at: Date.now(),
            shipping_waived_reason: reason || null
        });

        if (app) {
            alert('✅ 택배 발송이 생략 처리되었습니다.');
            currentManageApp = app;
            loadModalTab('shipping');
        } else {
            alert('❌ 처리에 실패했습니다.');
        }
    } catch (error) {
        console.error('Mark shipping waived error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// 택배 발송 생략 취소 (실제로 발송하기로 바뀐 경우)
async function undoShippingWaivedFromModal(appId) {
    if (!confirm('생략 처리를 취소하시겠습니까?\n\n다시 택배 발송 대기 상태로 돌아갑니다.')) {
        return;
    }

    try {
        const app = await supabaseAPI.patch('applications', appId, {
            shipping_waived: false,
            shipping_waived_at: null,
            shipping_waived_reason: null
        });

        if (app) {
            alert('✅ 생략 처리가 취소되었습니다.');
            currentManageApp = app;
            loadModalTab('shipping');
        } else {
            alert('❌ 처리에 실패했습니다.');
        }
    } catch (error) {
        console.error('Undo shipping waived error:', error);
        alert('❌ 오류가 발생했습니다.');
    }
}

// ===== 택배발송 탭 =====
function loadModalShippingTab(app) {
    const container = document.getElementById('modalTabShipping');

    let html = '';

    // 이용방법이 전달되지 않았으면
    if (!app.guide_sent) {
        html = `
            <div style="background: #ffffff; border-radius: 16px; padding: 24px; display: flex; align-items: center; gap: 14px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="width: 44px; height: 44px; border-radius: 12px; background: #eef1f5; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <i class="fas fa-lock" style="font-size: 16px; color: #64748b;"></i>
                </div>
                <div>
                    <div style="font-weight: 600; font-size: 15px; color: #1e293b; letter-spacing: -0.01em;">이용방법 전달 대기 중</div>
                    <div style="font-size: 12px; color: #64748b; margin-top: 4px; line-height: 1.6;">
                        이용방법을 먼저 전달해야 택배를 발송할 수 있습니다.
                    </div>
                </div>
            </div>
        `;
        container.innerHTML = html;
        return;
    }
    
    // 발송 생략 처리되었으면
    if (app.shipping_waived) {
        // 테두리 없이 톤으로 구역을 나눈다 (DESIGN.md: No-Line Rule, Tonal Layering)
        html = `
            <div style="background: #f2f8f4; border-radius: 16px; padding: 24px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 14px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #dcf0e3; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-box-open" style="font-size: 18px; color: #2f855a;"></i>
                    </div>
                    <div>
                        <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">택배 발송 생략</div>
                        <div style="font-size: 13px; color: #64748b; margin-top: 3px;">
                            ${new Date(app.shipping_waived_at).toLocaleString('ko-KR')}
                        </div>
                    </div>
                </div>

                <div style="background: #ffffff; padding: 16px 18px; border-radius: 12px; margin-top: 20px;">
                    <div style="font-size: 12px; color: #94a3b8; font-weight: 500; margin-bottom: 6px;">생략 사유</div>
                    <div style="font-size: 15px; color: ${app.shipping_waived_reason ? '#1e293b' : '#94a3b8'};">
                        ${app.shipping_waived_reason || '기록된 사유 없음'}
                    </div>
                </div>

                <div style="font-size: 12px; color: #94a3b8; margin-top: 18px; line-height: 1.7;">
                    실물 택배를 발송하지 않았으며, 알림톡도 발송되지 않았습니다.<br>
                    송장 출력·운송장 일괄등록 대상에서도 제외됩니다.
                </div>
            </div>

            <button onclick="undoShippingWaivedFromModal('${app.id}')"
                    style="display: block; margin: 18px auto 0; padding: 10px 16px; background: transparent; color: #64748b;
                           border: none; border-radius: 8px; font-size: 13px; font-weight: 500;
                           cursor: pointer; font-family: inherit; transition: 0.15s;"
                    onmouseover="this.style.background='#f1f5f9'; this.style.color='#475569';"
                    onmouseout="this.style.background='transparent'; this.style.color='#64748b';">
                <i class="fas fa-undo" style="margin-right: 6px; font-size: 11px;"></i>
                생략 처리 취소하고 발송 대기로 되돌리기
            </button>
        `;
        container.innerHTML = html;
        return;
    }

    // 이미 발송 완료되었으면
    if (app.shipping_completed) {
        html = `
            <div style="background: #f2f8f4; border-radius: 16px; padding: 24px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 14px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #dcf0e3; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-check" style="font-size: 17px; color: #2f855a;"></i>
                    </div>
                    <div>
                        <div style="font-weight: 700; font-size: 17px; color: #1e293b; letter-spacing: -0.01em;">택배 발송 완료</div>
                        <div style="font-size: 13px; color: #64748b; margin-top: 3px;">
                            ${new Date(app.shipping_completed_at).toLocaleString('ko-KR')}
                        </div>
                    </div>
                </div>
                ${app.shipping_tracking_number ? `
                <div style="background: #ffffff; padding: 16px 18px; border-radius: 12px; margin-top: 20px; display: flex; gap: 32px;">
                    <div>
                        <div style="font-size: 12px; color: #94a3b8; font-weight: 500; margin-bottom: 6px;">택배사</div>
                        <div style="font-size: 15px; font-weight: 600; color: #1e293b;">
                            ${app.shipping_courier || 'CJ대한통운'}
                        </div>
                    </div>
                    <div>
                        <div style="font-size: 12px; color: #94a3b8; font-weight: 500; margin-bottom: 6px;">운송장 번호</div>
                        <div style="font-size: 15px; font-weight: 600; color: #1e293b; font-family: 'SF Mono', Menlo, monospace; letter-spacing: 0.02em;">
                            ${app.shipping_tracking_number}
                        </div>
                    </div>
                </div>
                ` : ''}
            </div>
        `;
    } else {
        // 발송 대기 중 — 테두리 없이 면 위에 흰 카드를 올려 층을 만든다 (DESIGN.md)
        const infoRow = (label, value) => `
            <div style="display: flex; gap: 16px; padding: 9px 0;">
                <div style="font-size: 13px; color: #94a3b8; width: 76px; flex-shrink: 0;">${label}</div>
                <div style="font-size: 14px; color: #1e293b; font-weight: 500;">${value}</div>
            </div>
        `;

        html = `
            <div style="background: #fdf8ef; padding: 24px; border-radius: 16px; margin-bottom: 20px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 14px; margin-bottom: 20px;">
                    <div style="width: 44px; height: 44px; border-radius: 12px; background: #fbecd2; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <i class="fas fa-shipping-fast" style="font-size: 16px; color: #b45309;"></i>
                    </div>
                    <div>
                        <h3 style="font-size: 17px; font-weight: 700; color: #1e293b; margin: 0; letter-spacing: -0.01em;">택배 발송 관리</h3>
                        <p style="font-size: 12px; color: #64748b; margin: 3px 0 0 0;">
                            교재/자료를 발송하고 운송장 번호를 입력하세요.
                        </p>
                    </div>
                </div>

                <!-- 배송 정보 -->
                <div style="background: #ffffff; padding: 20px; border-radius: 12px; margin-bottom: 14px;">
                    <h4 style="font-size: 12px; font-weight: 600; color: #94a3b8; margin: 0 0 8px 0; letter-spacing: 0.02em;">배송 정보</h4>
                    ${infoRow('수령인', app.name)}
                    ${infoRow('연락처', app.phone)}
                    ${infoRow('배송지', app.address || '<span style="color:#cbd5e1;">주소 미입력</span>')}
                    ${infoRow('프로그램', app.assigned_program || '-')}
                    ${infoRow('시작일', app.schedule_start || '-')}
                </div>

                <!-- 발송 품목 -->
                <div style="background: #ffffff; padding: 20px; border-radius: 12px; margin-bottom: 14px;">
                    <h4 style="font-size: 12px; font-weight: 600; color: #94a3b8; margin: 0 0 8px 0; letter-spacing: 0.02em;">발송 품목</h4>
                    ${infoRow('노트', '빈 노트테이킹 <span style="color:#94a3b8; font-weight:400;">수기 작성용</span>')}
                    ${infoRow('교재', '보카 실물책 <span style="color:#94a3b8; font-weight:400;">어휘 학습</span>')}
                    ${infoRow('필기구', '연필, 연필깎이')}
                </div>

                <!-- 운송장 입력 -->
                <div style="background: #ffffff; padding: 20px; border-radius: 12px;">
                    <h4 style="font-size: 12px; font-weight: 600; color: #94a3b8; margin: 0 0 14px 0; letter-spacing: 0.02em;">운송장 정보</h4>

                    <div style="margin-bottom: 14px;">
                        <label style="display: block; font-size: 13px; color: #64748b; margin-bottom: 6px;">택배사</label>
                        <input type="text"
                               id="modalCourier"
                               value="CJ대한통운"
                               readonly
                               style="width: 100%; box-sizing: border-box; padding: 11px 13px; border: none; border-radius: 8px;
                                      background: #f1f5f9; font-size: 14px; color: #94a3b8; font-family: inherit; outline: none; cursor: default;">
                    </div>

                    <div style="margin-bottom: 18px;">
                        <label style="display: block; font-size: 13px; color: #64748b; margin-bottom: 6px;">
                            운송장 번호 <span style="font-size: 11px; color: #94a3b8;">선택</span>
                        </label>
                        <input type="text"
                               id="modalTrackingNumber"
                               placeholder="예: 123456789012"
                               style="width: 100%; box-sizing: border-box; padding: 11px 13px; border: none; border-radius: 8px;
                                      background: #f1f5f9; font-size: 14px; color: #1e293b; letter-spacing: 0.02em;
                                      font-family: 'SF Mono', Menlo, monospace; outline: none; transition: 0.15s;"
                               onfocus="this.style.boxShadow='0 0 0 2px #9480c5'; this.style.background='#ffffff';"
                               onblur="this.style.boxShadow='none'; this.style.background='#f1f5f9';">
                    </div>

                    <button onclick="markShippingCompletedFromModal('${app.id}')"
                            style="width: 100%; padding: 14px; background: linear-gradient(135deg, #9480c5 0%, #7c68a8 100%);
                                   color: white; border: none; border-radius: 10px; font-size: 15px; font-weight: 600;
                                   cursor: pointer; font-family: inherit; transition: 0.15s;
                                   box-shadow: 0 4px 16px rgba(25, 28, 29, 0.06);"
                            onmouseover="this.style.transform='translateY(-1px)';"
                            onmouseout="this.style.transform='none';">
                        <i class="fas fa-check-circle" style="margin-right: 7px; font-size: 13px;"></i>
                        택배 발송 완료
                    </button>
                </div>
            </div>

            <!-- 발송 생략: 테두리 대신 톤으로 구역을 나눈다 (DESIGN.md: No-Line Rule) -->
            <div style="background: #ffffff; padding: 24px; border-radius: 16px; box-shadow: 0 2px 20px rgba(25, 28, 29, 0.05);">
                <div style="display: flex; align-items: center; gap: 10px;">
                    <i class="fas fa-box-open" style="font-size: 14px; color: #94a3b8;"></i>
                    <h4 style="font-size: 14px; font-weight: 600; color: #1e293b; margin: 0; letter-spacing: -0.01em;">
                        택배를 발송하지 않는 경우
                    </h4>
                </div>
                <p style="font-size: 12px; color: #64748b; margin: 8px 0 20px 0; line-height: 1.7;">
                    해외 거주 등으로 실물 수령이 어려운 학생은 발송 없이 이 단계를 완료 처리할 수 있습니다.<br>
                    알림톡은 발송되지 않으며, 송장 출력·운송장 일괄등록 대상에서 제외됩니다.
                </p>

                <label style="display: block; font-size: 13px; color: #64748b; margin-bottom: 6px;">
                    생략 사유 <span style="font-size: 11px; color: #94a3b8;">선택 · 관리자만 확인</span>
                </label>
                <input type="text"
                       id="modalWaiveReason"
                       placeholder="예: 해외 거주 / 학생 요청"
                       style="width: 100%; box-sizing: border-box; padding: 11px 13px; border: none; border-radius: 8px;
                              background: #f4f6f9; font-size: 14px; color: #1e293b; font-family: inherit; outline: none; transition: 0.15s;"
                       onfocus="this.style.boxShadow='0 0 0 2px #9480c5'; this.style.background='#ffffff';"
                       onblur="this.style.boxShadow='none'; this.style.background='#f4f6f9';">

                <button onclick="markShippingWaivedFromModal('${app.id}')"
                        style="width: 100%; margin-top: 14px; padding: 12px; background: #ebe6f4; color: #4c1d95;
                               border: none; border-radius: 10px; font-size: 14px; font-weight: 600;
                               cursor: pointer; font-family: inherit; transition: 0.15s;"
                        onmouseover="this.style.background='#e0d8ef';"
                        onmouseout="this.style.background='#ebe6f4';">
                    <i class="fas fa-forward" style="margin-right: 7px; font-size: 12px;"></i>
                    발송 없이 완료 처리
                </button>
            </div>
        `;
    }

    container.innerHTML = html;
}

// 학생 화면 보기
function openStudentView() {
    if (currentManageApp) {
        window.open(`/application-detail.html?id=${currentManageApp.id}`, '_blank');
    }
}

// 알림 생성 함수
async function createNotification(notificationData) {
    try {
        await supabaseAPI.post('notifications', {
            application_id: notificationData.application_id,
            user_email: notificationData.user_email,
            type: notificationData.type,
            icon: notificationData.icon || 'fa-bell',
            message: notificationData.message,
            is_read: false,
            created_at: Date.now()
        });
    } catch (error) {
        console.error('알림 생성 중 오류:', error);
    }
}

// ===== 계약서 기한 유예 관리 (contract_deadline_override) =====

/**
 * 계약서 동의 기한 정보를 계산하여 반환
 * - contract_deadline_override가 있으면 해당 값 사용
 * - 없으면 contract_sent_at + 24시간
 */
function getContractDeadlineInfo(app) {
    let deadlineDate;
    let isOverride = false;

    if (app.contract_deadline_override) {
        deadlineDate = new Date(app.contract_deadline_override);
        isOverride = true;
    } else if (app.contract_sent_at) {
        deadlineDate = new Date(new Date(app.contract_sent_at).getTime() + 24 * 60 * 60 * 1000);
    } else {
        return { label: '-', inputValue: '', deadlineMs: null, isOverride: false };
    }

    const label = deadlineDate.toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: 'long', day: 'numeric',
        weekday: 'short',
        hour: '2-digit', minute: '2-digit', hour12: false
    });

    // datetime-local 입력값 (KST)
    const inputValue = isoToDatetimeLocalKst(deadlineDate.toISOString());

    return {
        label,
        inputValue,
        deadlineMs: deadlineDate.getTime(),
        isOverride
    };
}

/**
 * 계약서 기한 유예 저장
 * - DB에 contract_deadline_override 저장
 * - 유예 안내 알림톡 발송 (580221 — 검수 완료 후 연결)
 */
async function saveContractDeadlineOverride(appId) {
    const input = document.getElementById('contractDeadlineInput');
    if (!input || !input.value) {
        alert('유예 기한 날짜를 선택해주세요.');
        return;
    }

    const iso = datetimeLocalKstToIso(input.value);
    if (!iso) {
        alert('유효한 날짜를 선택해주세요.');
        return;
    }

    const kstLabel = new Date(iso).toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: 'long', day: 'numeric',
        weekday: 'short',
        hour: '2-digit', minute: '2-digit', hour12: false
    });

    if (!confirm(`계약서 동의 기한을 유예하시겠습니까?\n\n📅 ${kstLabel}\n\n학생에게 보이는 계약서 동의 마감 타이머가 이 시각 기준으로 변경되고,\n기한 연장 안내 알림톡이 발송됩니다.`)) {
        return;
    }

    try {
        const updated = await supabaseAPI.patch('applications', appId, {
            contract_deadline_override: iso,
            contract_deferral_reminder_sent_at: null  // 유예 재설정 시 리마인더 초기화
        });
        if (!updated) {
            alert('❌ 저장에 실패했습니다.');
            return;
        }
        currentManageApp = updated;

        // 유예 안내 알림톡 발송 (50221)
        try {
            await sendKakaoAlimTalk('contract_deferred', {
                name: updated.name || currentManageApp.name,
                phone: updated.phone || currentManageApp.phone,
                app_id: updated.id || currentManageApp.id,
                program: updated.assigned_program || currentManageApp.assigned_program || '',
                deadline: kstLabel
            });
        } catch (e) { console.warn('유예 안내 알림톡 발송 실패:', e); }

        alert(`✅ 계약서 동의 기한이 유예되었습니다.\n\n📅 ${kstLabel}\n\n학생에게 기한 연장 안내 알림톡이 발송되었습니다.`);
        loadModalTab('contract');
    } catch (e) {
        console.error('Save contract deadline override error:', e);
        alert('❌ 오류가 발생했습니다.\n\n' + (e.message || ''));
    }
}

/**
 * 계약서 기한 유예 초기화 (기본 24시간으로 복원)
 */
async function clearContractDeadlineOverride(appId) {
    if (!confirm('계약서 유예를 초기화하시겠습니까?\n\n기본 로직(계약서 발송 후 24시간)으로 돌아갑니다.')) {
        return;
    }

    try {
        const updated = await supabaseAPI.patch('applications', appId, {
            contract_deadline_override: null,
            contract_deferral_reminder_sent_at: null
        });
        if (!updated) {
            alert('❌ 초기화에 실패했습니다.');
            return;
        }
        currentManageApp = updated;
        alert('✅ 계약서 유예가 초기화되었습니다.\n\n기본 24시간 로직이 적용됩니다.');
        loadModalTab('contract');
    } catch (e) {
        console.error('Clear contract deadline override error:', e);
        alert('❌ 오류가 발생했습니다.\n\n' + (e.message || ''));
    }
}

// ===== 입금 기한 관리 (deposit_deadline_override) =====

/**
 * 입금 기한 정보를 계산하여 반환
 * - deposit_deadline_override가 있으면 해당 값 사용
 * - 없으면 contract_agreed_at + 24시간
 */
function getDepositDeadlineInfo(app) {
    let deadlineDate;
    let isOverride = false;

    if (app.deposit_deadline_override) {
        deadlineDate = new Date(app.deposit_deadline_override);
        isOverride = true;
    } else if (app.contract_agreed_at) {
        deadlineDate = new Date(new Date(app.contract_agreed_at).getTime() + 24 * 60 * 60 * 1000);
    } else {
        return { label: '-', inputValue: '', deadlineMs: null, isOverride: false };
    }

    const label = deadlineDate.toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: 'long', day: 'numeric',
        weekday: 'short',
        hour: '2-digit', minute: '2-digit', hour12: false
    });

    // datetime-local 입력값 (KST)
    const inputValue = isoToDatetimeLocalKst(deadlineDate.toISOString());

    return {
        label,
        inputValue,
        deadlineMs: deadlineDate.getTime(),
        isOverride
    };
}

/**
 * 입금 기한 override 저장
 */
async function saveDepositDeadlineOverride(appId) {
    const input = document.getElementById('depositDeadlineInput');
    if (!input || !input.value) {
        alert('입금 기한 날짜를 선택해주세요.');
        return;
    }

    const iso = datetimeLocalKstToIso(input.value);
    if (!iso) {
        alert('유효한 날짜를 선택해주세요.');
        return;
    }

    const kstLabel = new Date(iso).toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric', month: 'long', day: 'numeric',
        weekday: 'short',
        hour: '2-digit', minute: '2-digit', hour12: false
    });

    if (!confirm(`입금 기한을 다음으로 지정하시겠습니까?\n\n📅 ${kstLabel}\n\n학생에게 보이는 입금 마감 타이머가 이 시각 기준으로 변경됩니다.`)) {
        return;
    }

    try {
        const updated = await supabaseAPI.patch('applications', appId, {
            deposit_deadline_override: iso
        });
        if (!updated) {
            alert('❌ 저장에 실패했습니다.');
            return;
        }
        currentManageApp = updated;
        alert(`✅ 입금 기한이 지정되었습니다.\n\n📅 ${kstLabel}`);
        loadModalTab('contract');
    } catch (e) {
        console.error('Save deposit deadline override error:', e);
        alert('❌ 오류가 발생했습니다.\n\n' + (e.message || ''));
    }
}

/**
 * 입금 기한 override 초기화 (기본 24시간으로 복원)
 */
async function clearDepositDeadlineOverride(appId) {
    if (!confirm('입금 기한을 초기화하시겠습니까?\n\n기본 로직(계약 동의 후 24시간)으로 돌아갑니다.')) {
        return;
    }

    try {
        const updated = await supabaseAPI.patch('applications', appId, {
            deposit_deadline_override: null
        });
        if (!updated) {
            alert('❌ 초기화에 실패했습니다.');
            return;
        }
        currentManageApp = updated;
        alert('✅ 입금 기한이 초기화되었습니다.\n\n기본 24시간 로직이 적용됩니다.');
        loadModalTab('contract');
    } catch (e) {
        console.error('Clear deposit deadline override error:', e);
        alert('❌ 오류가 발생했습니다.\n\n' + (e.message || ''));
    }
}

// ESC 키로 모달 닫기
document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        const modal = document.getElementById('manageModal');
        if (modal && modal.style.display === 'flex') {
            closeManageModal();
        }
    }
});

// ===== 수강 상태 (표시만, 2026-10-12 환불처리 1단계) =====
// 환불·중도포기 처리는 개별분석 탭의 일시정지·환불 카드(renderPauseBlockCard)에서 한다. 여기서는 내챌·첨삭 상태를 읽기만 한다.
// (옛 "환불완료/중도포기" 버튼은 app_status 만 바꿔 아무것도 멈추지 못했고, 기록이 두 갈래로 생기는 것을 막기 위해 제거 — 계획서 S15)
function renderAppStatusSection(app) {
    const live = getAppLiveStatus(app);
    const corr = getCorrectionStatus(app);
    if (!live && !corr) return ''; // 세팅 미완료면 표시 안 함
    const chip = (st) => `<span style="display:inline-flex; align-items:center; gap:6px; padding:8px 16px; border-radius:20px; font-size:14px; font-weight:600; background:${st.bg || '#f1f5f9'}; color:${st.color};"><i class="fas ${st.icon}"></i> ${st.adminLabel || st.label}</span>`;
    const stopLine = (stop) => stop ? `<div style="font-size:12px; color:#64748b; margin-top:6px;">${stop.kind === 'dropped' ? '중도포기' : '환불'} · 요청일 ${stop.requested_on || '-'} · ${Number(stop.amount || 0).toLocaleString()}원${stop.reason ? ' · ' + escapeHtml(stop.reason) : ''}${stop.legacy ? ' · (옛 방식 기록)' : (stop.paid_at ? ' · 입금 완료' : ' · <b style="color:#b45309;">환불 미입금</b>')}</div>` : '';
    return `
    <div class="info-card" style="margin-top: 24px;">
        <h3 class="info-card-title"><i class="fas fa-flag"></i> 수강 상태 <span style="font-size:12px; font-weight:400; color:#94a3b8; margin-left:8px;">정지·환불 처리는 개별분석 탭에서</span></h3>
        <div style="display:flex; flex-direction:column; gap:12px; padding:12px 0;">
            <div><span style="font-size:12px; color:#94a3b8; margin-right:10px;">내벨업챌린지</span>${live ? chip(live) : '<span style="font-size:13px; color:#94a3b8;">세팅 전</span>'}${stopLine(getActiveStop(app, 'challenge'))}</div>
            ${(app.correction_enabled || corr) ? `<div><span style="font-size:12px; color:#94a3b8; margin-right:10px;">스라첨삭</span>${corr ? chip(corr) : '<span style="font-size:13px; color:#94a3b8;">-</span>'}${stopLine(getActiveStop(app, 'correction'))}</div>` : ''}
        </div>
    </div>`;
}

// ===== 일시정지 관리 섹션 (2026-10-06, 2단계) =====
// 정지·재개·취소는 서버 함수(schedule_pause_set / _resume / _cancel)가 한 트랜잭션으로 처리한다(날짜 밀기·되돌리기 포함).
function _pauseKrDate(ymd) {
    if (!ymd) return '추후 안내';
    const d = ymdToUtcDate(ymd);
    if (!d) return String(ymd);
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${days[d.getUTCDay()]})`;
}
function _pauseLastSundayYmd() {
    const t = getEffectiveToday();
    return ymdAddDays(utcDateToYmd(t), -t.getUTCDay());
}
// 정지 시작일과 같은 요일 중 오늘 이후 첫 날(재개일 기본값)
function _pauseNextSameWeekday(fromYmd) {
    const today = _pauseTodayYmd();
    let v = ymdAddDays(fromYmd, 7);
    while (v < today) v = ymdAddDays(v, 7);
    return v;
}
function _pauseAdminName() {
    try { const u = JSON.parse(localStorage.getItem('iontoefl_user') || 'null'); return (u && (u.name || u.email)) || 'admin'; } catch (e) { return 'admin'; }
}

// ===== 일시정지 — 개별분석 탭의 일정 옆 (2026-10-08, 3단계) =====
// 읽기 전용이면 상태·이력만, "수정"을 누르면 정지·재개·취소 버튼(즉시 적용 — 연장 적용과 같은 방식). 누른 뒤엔 블록만 다시 그린다.
var _analysisEditing = false;

// 진행 중(또는 정지 중)인 종류만 자격. 종료일 없는 옛 자기주도는 미지원(D15·V3).
function _pauseKindEligible(app, kind) {
    if (!app) return false;
    if (kind === 'challenge') {
        const live = getAppLiveStatus(app);
        return !!live && (live.key === 'active' || live.key === 'paused') && !(app.self_paced && !app.self_paced_end_date);
    }
    const corr = app.correction_enabled ? getCorrectionStatus(app) : null;
    return !!corr && (corr.key === 'active' || corr.key === 'ext_active' || corr.key === 'paused');
}

// 환불 버튼 자격: 입금 확인된 챌린지 신청서면 언제나(시작 전·종료 후 포함, 계획서 통보 8). 첨삭 쪽은 첨삭이 켜져 있거나 이미 첨삭 환불 기록이 있을 때.
function _stopKindEligible(app, kind) {
    if (!app || app.deposit_confirmed_by_admin !== true || app.deleted === true) return false;
    if (app.application_type && app.application_type !== 'challenge') return false;
    if (kind === 'correction') return !!(app.correction_enabled || getActiveStop(app, 'correction'));
    return true;
}

// ===== 수강 관리 (2026-10-12) — 표(상품 2줄) · 줄 끝 [관리 ▾] 메뉴 · 동작별 작은 창 · 토스트 =====
//   관리 화면의 흔한 방식 그대로: 상태를 보고 → 메뉴에서 동작을 고르고 → 작은 창에서 필요한 칸만 채우고 확인. 설명문 없음, 수정 모드와 무관, 브라우저 팝업 없음.
//   개별분석 탭 맨 위(pauseBlockWrap_challenge)에 한 번 그린다. 처리는 서버 RPC(정지: schedule_pause_*, 환불: service_stop_*)로 즉시 적용.
var _manageForm = null;   // (옛 입력칸 상태 — 더 이상 쓰지 않음, 호환용)

function renderPauseBlockCard(app, kind) {
    if (kind !== 'challenge') return '';
    const rows = ['challenge', 'correction'].map(k => _mgRow(app, k)).filter(Boolean);
    const restartRow = _mgRestartRow(app);   // 재시작(수강 2) — 끝난 수강 1 신청서에만 보임
    if (restartRow) rows.push(restartRow);
    const resetRow = _mgResetRow(app);       // 리셋 — 입금 확인된 챌린지 신청서(진행 중·종료 모두), 2026-10-18
    if (resetRow) rows.push(resetRow);
    if (rows.length === 0) return '';
    return `
    <div style="background:#ffffff; border-radius:14px; padding:14px 22px 10px; margin-bottom:24px; box-shadow:0 2px 20px rgba(25,28,29,0.05);">
        <div style="display:flex; align-items:center; gap:8px; font-size:14px; font-weight:700; color:#1e293b; margin-bottom:4px;"><i class="fas fa-sliders-h" style="color:#7c3aed;"></i> 수강 관리${(typeof isRestartApp === 'function' && isRestartApp(app)) ? ' <span style="display:inline-block; background:#e7dce7; color:#5b4a7d; font-size:11px; font-weight:700; padding:2px 9px; border-radius:999px; margin-left:6px;">수강 2 · 재시작</span>' : ''}</div>
        ${rows.join('')}
        ${_mgHistory(app)}
    </div>`;
}

// 상품 한 줄: 상품명 · 상태 칩 · 요약 · [관리 ▾]
function _mgRow(app, kind) {
    const label = kind === 'challenge' ? '내벨업챌린지' : '스라첨삭';
    const stop = getActiveStop(app, kind);
    const st = kind === 'challenge' ? getAppLiveStatus(app) : ((app.correction_enabled || stop) ? getCorrectionStatus(app) : null);
    const actions = _mgActions(app, kind);
    if (!st && actions.length === 0) return '';
    const chip = st
        ? `<span style="display:inline-flex; align-items:center; gap:5px; padding:4px 11px; border-radius:20px; font-size:12px; font-weight:600; background:${st.bg || (st.color + '1f')}; color:${st.color}; white-space:nowrap;"><i class="fas ${st.icon}"></i> ${st.adminLabel || st.label}</span>`
        : '<span style="font-size:12px; color:#94a3b8;">세팅 전</span>';
    let summary = '';
    if (stop) {
        summary = [stop.requested_on ? _pauseKrDate(stop.requested_on) + ' 요청' : '', stop.kind === 'dropped' ? '' : Number(stop.amount || 0).toLocaleString() + '원',
                   stop.legacy ? '옛 기록' : (stop.paid_at ? '<span style="color:#15803d;">입금 완료</span>' : (stop.kind === 'dropped' ? '' : '<span style="color:#b45309;">미입금</span>')),
                   stop.reason ? escapeHtml(stop.reason) : ''].filter(Boolean).join(' · ');
    } else {
        const ap = getActivePause(app, kind), sp = getScheduledPause(app, kind);
        if (ap) summary = `${_pauseKrDate(ap.paused_from)}부터 · ${ap.resume_on ? _pauseKrDate(ap.resume_on) + ' 재개' : '재개일 미정'}`;
        else if (sp) summary = `${_pauseKrDate(sp.paused_from)} 정지 예약${sp.resume_on ? ' · ' + _pauseKrDate(sp.resume_on) + ' 재개' : ''}`;
    }
    const menuBtn = actions.length
        ? `<button type="button" id="mgBtn_${kind}" onclick="mgToggleMenu('${kind}')" aria-haspopup="menu" aria-expanded="false" style="padding:7px 12px; border:none; border-radius:8px; background:#f3f4f5; color:#334155; cursor:pointer; font-size:13px; font-weight:600; white-space:nowrap; transition:background .15s;" onmouseover="this.style.background='#e9ebee'" onmouseout="this.style.background='#f3f4f5'">관리 <i class="fas fa-chevron-down" style="font-size:11px; margin-left:4px; color:#64748b;"></i></button>
           <div id="mgMenu_${kind}" role="menu" style="display:none; position:absolute; right:0; top:calc(100% + 6px); min-width:200px; background:#fff; border-radius:12px; box-shadow:0 12px 32px rgba(25,28,29,0.14); padding:6px; z-index:50; opacity:0; transform:translateY(-4px); transition:opacity .15s, transform .15s;">
               ${actions.map(a => `<button type="button" role="menuitem" onclick="mgAction('${kind}','${a.id}')" style="display:flex; align-items:center; gap:10px; width:100%; text-align:left; padding:9px 12px; border:none; border-radius:8px; background:none; color:${a.danger ? '#a53b22' : '#1e293b'}; cursor:pointer; font-size:13px; font-weight:500;" onmouseover="this.style.background='#f3f4f5'" onmouseout="this.style.background='none'"><i class="fas ${a.icon}" style="width:14px; color:${a.danger ? '#a53b22' : '#64748b'};"></i>${a.label}</button>`).join('')}
           </div>`
        : (stop && stop.legacy ? '<span style="font-size:12px; color:#94a3b8;">옛 방식 기록</span>' : '');
    return `
        <div style="display:flex; align-items:center; gap:14px; padding:12px 0;">
            <div style="width:110px; flex-shrink:0; font-size:14px; font-weight:700; color:#1e293b;">${label}</div>
            <div style="flex:1; display:flex; align-items:center; gap:10px; flex-wrap:wrap; min-width:0;">${chip}<span style="font-size:12.5px; color:#475569;">${summary}</span></div>
            <div style="position:relative; flex-shrink:0;">${menuBtn}</div>
        </div>`;
}

// 상태별로 가능한 동작만 (메뉴 항목)
function _mgActions(app, kind) {
    const out = [];
    const stop = getActiveStop(app, kind);
    if (stop) {
        if (stop.legacy) return out;
        if (stop.kind !== 'dropped') out.push(stop.paid_at ? { id: 'unpaid', label: '입금 완료 해제', icon: 'fa-times' } : { id: 'paid', label: '입금 완료로 표시', icon: 'fa-check' });
        out.push({ id: 'withdraw', label: (stop.kind === 'dropped' ? '중도포기' : '환불') + ' 철회', icon: 'fa-rotate-left', danger: true });
        return out;
    }
    const ap = getActivePause(app, kind), sp = getScheduledPause(app, kind);
    if (_pauseKindEligible(app, kind)) {
        if (ap) {
            if (ap.resume_on) { out.push({ id: 'reschedule', label: '재개일 변경', icon: 'fa-calendar-alt' }); out.push({ id: 'indefinite', label: '무기한 정지로 전환', icon: 'fa-infinity' }); }
            else out.push({ id: 'resume', label: '재개일 정하기', icon: 'fa-play' });
            if (ap.undo) out.push({ id: 'undo', label: '정지 되돌리기', icon: 'fa-undo' });
        } else if (sp) {
            out.push({ id: 'cancel', label: '정지 예약 취소', icon: 'fa-times' });
        } else {
            out.push({ id: 'pause', label: '일시정지', icon: 'fa-pause' });
        }
    }
    if (_stopKindEligible(app, kind)) {
        out.push({ id: 'refund', label: '환불', icon: 'fa-undo', danger: true });
        out.push({ id: 'drop', label: '중도포기', icon: 'fa-user-slash', danger: true });
    }
    return out;
}

function mgToggleMenu(kind) {
    // 메뉴는 body에 띄운다(모달 스크롤·겹침 영향 없음). 같은 버튼을 다시 누르면 닫힘.
    const btn = document.getElementById('mgBtn_' + kind);
    const src = document.getElementById('mgMenu_' + kind);
    const wasOpen = !!document.getElementById('mgMenuPop') && document.getElementById('mgMenuPop').dataset.kind === kind;
    mgCloseMenus();
    if (wasOpen || !btn || !src) return;
    const pop = document.createElement('div');
    pop.id = 'mgMenuPop'; pop.dataset.kind = kind; pop.setAttribute('role', 'menu');
    pop.innerHTML = src.innerHTML;
    const r = btn.getBoundingClientRect();
    pop.style.cssText = `position:fixed; top:${r.bottom + 6}px; right:${Math.max(8, window.innerWidth - r.right)}px; min-width:200px; background:#fff; border-radius:12px; box-shadow:0 12px 32px rgba(25,28,29,0.14); padding:6px; z-index:10040; opacity:0; transform:translateY(-4px); transition:opacity .15s, transform .15s;`;
    document.body.appendChild(pop);
    requestAnimationFrame(() => { pop.style.opacity = '1'; pop.style.transform = 'translateY(0)'; });
    btn.setAttribute('aria-expanded', 'true');
    setTimeout(() => { document.addEventListener('click', _mgOutside); document.addEventListener('keydown', _mgEsc); window.addEventListener('scroll', mgCloseMenus, true); }, 0);
}
function mgCloseMenus() {
    const pop = document.getElementById('mgMenuPop'); if (pop) pop.remove();
    document.querySelectorAll('[id^="mgBtn_"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    document.removeEventListener('click', _mgOutside); document.removeEventListener('keydown', _mgEsc); window.removeEventListener('scroll', mgCloseMenus, true);
}
function _mgOutside(e) { if (!e.target.closest('#mgMenuPop, [id^="mgBtn_"]')) mgCloseMenus(); }
function _mgEsc(e) { if (e.key === 'Escape') mgCloseMenus(); }

// 메뉴 항목 → 작은 창
function mgAction(kind, id) {
    mgCloseMenus();
    const app = currentManageApp; if (!app) return;
    if (kind === 'restart') { _mgRestartAction(id); return; }   // 재시작(수강 2) 허용·취소
    if (kind === 'reset') { _mgResetAction(id); return; }       // 리셋·되돌리기 (2026-10-18)
    const label = kind === 'challenge' ? '내벨업챌린지' : '스라첨삭';
    const stop = getActiveStop(app, kind);
    const ap = getActivePause(app, kind);
    const inputStyle = 'width:100%; box-sizing:border-box; padding:10px 12px; border:none; border-radius:8px; background:#f3f4f5; font-family:\'Pretendard\'; font-size:14px; outline:none;';
    const field = (lbl, html, hint) => `<div style="margin-bottom:12px;"><label style="display:block; font-size:12.5px; font-weight:600; color:#475569; margin-bottom:6px;">${lbl}${hint ? ` <span style="font-weight:400; color:#94a3b8;">${hint}</span>` : ''}</label>${html}</div>`;
    const today = _pauseTodayYmd();
    const rpc = (fn, args) => supabaseAPI.rpc(fn, Object.assign({ p_app_id: app.id }, args));
    const by = _pauseAdminName();
    const dateDiff = (a, b) => Math.round((ymdToUtcDate(b) - ymdToUtcDate(a)) / 86400000);

    if (id === 'paid' || id === 'unpaid') {
        _mgRun(() => rpc('service_stop_mark_paid', { p_entry_id: stop.id, p_paid: id === 'paid', p_by: by }), id === 'paid' ? `${label} 입금 완료로 표시했어요` : `${label} 입금 완료 표시를 해제했어요`);
        return;
    }
    if (id === 'withdraw') {
        const k = stop.kind === 'dropped' ? '중도포기' : '환불';
        _mgDialog({ title: `${label} ${k} 철회`, danger: true, confirmLabel: '철회',
            body: `<p style="margin:0 0 6px; font-size:14px; color:#1e293b;">${label}을(를) 다시 <b>진행중</b>으로 되돌립니다.</p><p style="margin:0; font-size:12.5px; color:#64748b;">기록은 남고, 날짜는 밀지 않습니다. 학생에게 알림은 가지 않습니다.</p>`,
            onConfirm: () => rpc('service_stop_withdraw', { p_entry_id: stop.id, p_by: by }), toast: `${label} ${k}을(를) 철회했어요` });
        return;
    }
    if (id === 'refund' || id === 'drop') {
        const isDrop = id === 'drop';
        const otherStopped = kind === 'challenge' ? !!getActiveStop(app, 'correction') : !!getActiveStop(app, 'challenge');
        const targetSel = kind === 'correction' ? '' : (app.correction_enabled && !otherStopped
            ? field('범위', `<select id="mg_target" style="${inputStyle}"><option value="both">내벨업챌린지 + 스라첨삭</option><option value="challenge">내벨업챌린지만 (첨삭은 계속)</option></select>`)
            : '');
        _mgDialog({ title: `${label} ${isDrop ? '중도포기' : '환불'}`, danger: true, confirmLabel: isDrop ? '중도포기 처리' : '환불 처리',
            body: targetSel
                + field('요청일', `<input type="date" id="mg_requested" value="${today}" max="${today}" style="${inputStyle}">`, '이날부터 중단')
                + (isDrop ? '' : field('환불 금액(원)', `<input type="number" id="mg_amount" value="0" min="0" step="1000" style="${inputStyle}">`))
                + field('메모', `<input type="text" id="mg_reason" placeholder="선택" style="${inputStyle}">`)
                // 안내 카톡은 환불만(50252~50254). 중도포기 안내 템플릿은 없어서 체크 자체를 안 보인다(2026-10-13)
                + (isDrop ? '' : `<label style="display:flex; align-items:center; gap:8px; font-size:13px; color:#475569; cursor:pointer;"><input type="checkbox" id="mg_notify" checked> 학생에게 안내 카톡 보내기</label>`),
            validate: () => {
                const r = document.getElementById('mg_requested').value; if (!r) return '요청일을 입력하세요.';
                if (!isDrop && (parseInt(document.getElementById('mg_amount').value, 10) || 0) < 0) return '금액을 확인하세요.';
                return null;
            },
            onConfirm: () => rpc('service_stop_set', {
                p_kind: isDrop ? 'dropped' : 'refund',
                p_target: kind === 'correction' ? 'correction' : ((document.getElementById('mg_target') || {}).value || 'challenge'),
                p_amount: isDrop ? 0 : (parseInt(document.getElementById('mg_amount').value, 10) || 0),
                p_reason: (document.getElementById('mg_reason').value || '').trim() || null,
                p_requested_on: document.getElementById('mg_requested').value,
                p_notify: !isDrop && !!(document.getElementById('mg_notify') || {}).checked, p_by: by }),
            toast: `${label} ${isDrop ? '중도포기' : '환불'} 처리했어요` });
        return;
    }
    if (id === 'pause') {
        _mgDialog({ title: `${label} 일시정지`, confirmLabel: '정지',
            body: field('정지 시작일', `<input type="date" id="mg_from" value="${today}" min="${_pauseLastSundayYmd()}" max="${ymdAddDays(today, 180)}" style="${inputStyle}">`, '소급은 최근 일요일까지')
                + field('재개일', `<input type="date" id="mg_resume" value="" style="${inputStyle}">`, '비우면 무기한 · 정지 시작일과 같은 요일')
                + field('메모', `<input type="text" id="mg_note" placeholder="선택 — 예: 여행, 시험 연기" style="${inputStyle}">`),
            validate: () => {
                const from = document.getElementById('mg_from').value, resume = document.getElementById('mg_resume').value;
                if (!from) return '정지 시작일을 입력하세요.';
                if (resume) { const d = dateDiff(from, resume); if (d <= 0) return '재개일은 정지 시작일 뒤여야 합니다.'; if (d % 7 !== 0) return `재개일은 정지 시작일과 같은 요일이어야 합니다. 예: ${ymdAddDays(from, 7)}, ${ymdAddDays(from, 14)}`; }
                return null;
            },
            onConfirm: () => rpc('schedule_pause_set', { p_kind: kind, p_paused_from: document.getElementById('mg_from').value, p_resume_on: document.getElementById('mg_resume').value || null, p_note: (document.getElementById('mg_note').value || '').trim() || null, p_by: by }),
            toast: `${label} 일시정지를 등록했어요` });
        return;
    }
    if (id === 'resume' || id === 'reschedule') {
        const cur = ap.resume_on || _pauseNextSameWeekday(ap.paused_from);
        _mgDialog({ title: id === 'resume' ? `${label} 재개일 정하기` : `${label} 재개일 변경`, confirmLabel: id === 'resume' ? '재개 확정' : '변경',
            body: field('재개일', `<input type="date" id="mg_resume" value="${cur}" min="${ap.paused_from}" step="7" style="${inputStyle}">`, `정지 시작일 ${_pauseKrDate(ap.paused_from)}과 같은 요일`),
            validate: () => { const r = document.getElementById('mg_resume').value; if (!r) return '재개일을 입력하세요.'; const d = dateDiff(ap.paused_from, r); if (d <= 0 || d % 7 !== 0) return '재개일은 정지 시작일과 같은 요일(7일 단위)이어야 합니다.'; if (r < today) return '재개일은 오늘 이후여야 합니다.'; if (id === 'reschedule' && r === ap.resume_on) return '재개일이 지금과 같습니다.'; return null; },
            onConfirm: () => rpc('schedule_pause_reschedule', { p_kind: kind, p_resume_on: document.getElementById('mg_resume').value, p_by: by }),
            toast: id === 'resume' ? `${label} 재개일을 확정했어요` : `${label} 재개일을 변경했어요` });
        return;
    }
    if (id === 'indefinite') {
        _mgDialog({ title: `${label} 무기한 정지로 전환`, confirmLabel: '전환',
            body: `<p style="margin:0; font-size:14px; color:#1e293b;">재개일 ${_pauseKrDate(ap.resume_on)}을 지우고 무기한 정지로 바꿉니다.</p><p style="margin:6px 0 0; font-size:12.5px; color:#64748b;">밀어 둔 날짜는 되돌리고, 나중에 재개일을 다시 정하면 그때 밉니다.</p>`,
            onConfirm: () => rpc('schedule_pause_reschedule', { p_kind: kind, p_resume_on: null, p_by: by }), toast: `${label} 무기한 정지로 바꿨어요` });
        return;
    }
    if (id === 'undo') {
        _mgDialog({ title: `${label} 정지 되돌리기`, danger: true, confirmLabel: '되돌리기',
            body: `<p style="margin:0; font-size:14px; color:#1e293b;">정지를 등록하기 전 상태로 정확히 되돌립니다.</p><p style="margin:6px 0 0; font-size:12.5px; color:#64748b;">등록 뒤 제출이나 날짜 변화가 있었으면 서버가 거절합니다. 알림은 가지 않습니다.</p>`,
            onConfirm: () => rpc('schedule_pause_undo', { p_kind: kind, p_by: by }), toast: `${label} 정지를 되돌렸어요` });
        return;
    }
    if (id === 'cancel') {
        _mgDialog({ title: `${label} 정지 예약 취소`, confirmLabel: '예약 취소',
            body: `<p style="margin:0; font-size:14px; color:#1e293b;">예약된 정지를 취소합니다. 밀어 둔 날짜가 있으면 되돌립니다.</p>`,
            onConfirm: () => rpc('schedule_pause_cancel', { p_kind: kind, p_by: by }), toast: `${label} 정지 예약을 취소했어요` });
        return;
    }
}

// 작은 창: 제목 · 본문(칸) · [취소] [확인]. 확인 → 스피너 → 성공: 닫고 토스트·표 갱신 / 실패: 창 안 빨간 한 줄
function _mgDialog(o) {
    _mgDialogClose();
    const wrap = document.createElement('div');
    wrap.id = 'mgDialog';
    wrap.style.cssText = 'position:fixed; inset:0; z-index:10050; display:flex; align-items:center; justify-content:center; background:rgba(25,28,29,0.28); opacity:0; transition:opacity .16s;';
    wrap.innerHTML = `
        <div role="dialog" aria-modal="true" style="width:min(460px, calc(100vw - 32px)); background:#fff; border-radius:16px; padding:22px 24px 18px; box-shadow:0 24px 60px rgba(25,28,29,0.18); transform:translateY(8px) scale(.98); transition:transform .16s;">
            <div style="font-size:16px; font-weight:700; color:#1e293b; margin-bottom:14px;">${o.title}</div>
            <div>${o.body}</div>
            <div id="mgDialogErr" style="display:none; margin-top:10px; font-size:12.5px; color:#ba1a1a;"></div>
            <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
                <button type="button" onclick="_mgDialogClose()" style="padding:10px 16px; border:none; border-radius:8px; background:#f3f4f5; color:#334155; cursor:pointer; font-size:14px; font-weight:600;">취소</button>
                <button type="button" id="mgDialogOk" style="padding:10px 18px; border:none; border-radius:8px; background:${o.danger ? '#a53b22' : '#7c3aed'}; color:#fff; cursor:pointer; font-size:14px; font-weight:700; min-width:96px;">${o.confirmLabel || '확인'}</button>
            </div>
        </div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => { wrap.style.opacity = '1'; const box = wrap.firstElementChild; box.style.transform = 'translateY(0) scale(1)'; });
    const first = wrap.querySelector('input, select'); if (first) setTimeout(() => first.focus(), 60);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) _mgDialogClose(); });
    wrap._esc = (e) => { if (e.key === 'Escape') _mgDialogClose(); if (e.key === 'Enter' && e.target && e.target.tagName !== 'TEXTAREA') { e.preventDefault(); document.getElementById('mgDialogOk')?.click(); } };
    document.addEventListener('keydown', wrap._esc);
    document.getElementById('mgDialogOk').onclick = async () => {
        const err = o.validate ? o.validate() : null;
        const errEl = document.getElementById('mgDialogErr');
        if (err) { errEl.textContent = err; errEl.style.display = 'block'; return; }
        const ok = document.getElementById('mgDialogOk');
        ok.disabled = true; ok.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        try {
            await o.onConfirm();
            _mgDialogClose();
            _mgToast(o.toast || '처리했어요');
            if (currentManageApp) await _refreshPauseBlocks(currentManageApp.id);
        } catch (e) {
            console.error('수강 관리 처리 실패:', e);
            errEl.textContent = e.message || '처리하지 못했어요.'; errEl.style.display = 'block';
            ok.disabled = false; ok.textContent = o.confirmLabel || '확인';
        }
    };
}
function _mgDialogClose() {
    const w = document.getElementById('mgDialog'); if (!w) return;
    if (w._esc) document.removeEventListener('keydown', w._esc);
    w.style.opacity = '0'; setTimeout(() => w.remove(), 160);
}
// 창 없이 바로 처리(입금 표시 토글)
async function _mgRun(fn, toast) {
    try { await fn(); _mgToast(toast); if (currentManageApp) await _refreshPauseBlocks(currentManageApp.id); }
    catch (e) { console.error(e); _mgToast('처리하지 못했어요: ' + (e.message || ''), true); }
}
function _mgToast(msg, isErr) {
    document.getElementById('mgToast')?.remove();
    const t = document.createElement('div');
    t.id = 'mgToast';
    t.style.cssText = `position:fixed; left:50%; bottom:28px; transform:translate(-50%, 12px); z-index:10060; padding:11px 18px; border-radius:12px; background:${isErr ? '#a53b22' : '#191c1d'}; color:#fff; font-size:13.5px; font-weight:600; box-shadow:0 12px 32px rgba(25,28,29,0.2); opacity:0; transition:opacity .18s, transform .18s; max-width:calc(100vw - 32px);`;
    t.textContent = msg;
    document.body.appendChild(t);
    requestAnimationFrame(() => { t.style.opacity = '1'; t.style.transform = 'translate(-50%, 0)'; });
    setTimeout(() => { t.style.opacity = '0'; t.style.transform = 'translate(-50%, 12px)'; setTimeout(() => t.remove(), 200); }, 3000);
}

// 이력(정지·환불 합쳐 최신순), 접힘
function _mgHistory(app) {
    const items = [];
    for (const kind of ['challenge', 'correction']) {
        const label = kind === 'challenge' ? '내벨업챌린지' : '스라첨삭';
        for (const e of getPauseEntries(app, kind)) {
            const st = e.status === 'canceled' ? (e.undone_at ? '되돌림' : '취소') : e.status === 'resumed' ? '재개됨' : (e.resume_on ? '정지' : '정지(무기한)');
            items.push({ t: e.created_at || e.paused_from || '', html: `<i class="fas fa-pause-circle" style="color:#ea580c; width:14px;"></i> ${label} · ${_pauseKrDate(e.paused_from)} ~ ${e.resume_on ? _pauseKrDate(e.resume_on) : '미정'} — ${st}${(e.shift_days && e.status !== 'canceled') ? ` · ${e.shift_days}일 밀림` : ''}${e.note ? ` · ${escapeHtml(e.note)}` : ''}` });
        }
    }
    const tl = (t) => t === 'both' ? '둘 다' : t === 'correction' ? '스라첨삭' : '내벨업챌린지';
    for (const e of getStopEntries(app)) {
        items.push({ t: e.created_at || '', html: `<i class="fas fa-undo" style="color:#a53b22; width:14px;"></i> ${e.kind === 'dropped' ? '중도포기' : '환불'} · ${tl(e.target)}${e.requested_on ? ' · ' + _pauseKrDate(e.requested_on) + ' 요청' : ''}${e.kind === 'dropped' ? '' : ' · ' + Number(e.amount || 0).toLocaleString() + '원'} — ${e.status === 'active' ? (e.paid_at ? '처리됨 · 입금 완료' : '처리됨') : '철회됨'}${e.reason ? ` · ${escapeHtml(e.reason)}` : ''}` });
    }
    // 리셋 이력 (2026-10-18)
    for (const e of (typeof _resetEntries === 'function' ? _resetEntries(app) : [])) {
        const prev = e.prev || {};
        const corr = e.corr_action === 'restart' ? '첨삭 처음부터' : e.corr_action === 'keep' ? '첨삭 그대로' : '';
        const modeLabel = e.mode === 'selfpaced' ? '자기주도' : e.mode === 'standard' ? 'Standard' : e.mode === 'fast' ? 'Fast' : e.mode === 'australia' ? '호주' : '';
        items.push({ t: e.at || '', html: `<i class="fas fa-history" style="color:#b45309; width:14px;"></i> 리셋 · ${_pauseKrDate(String(e.at || '').slice(0, 10))} · 새 시작일 ${e.new_start ? _pauseKrDate(String(e.new_start).slice(0, 10)) : '-'}${modeLabel ? ' · ' + modeLabel : ''}${corr ? ' · ' + corr : ''} — ${e.undone_at ? '되돌림' : '처리됨'}${e.reason ? ` · ${escapeHtml(e.reason)}` : ''} <span style="color:#94a3b8;">(리셋 전: ${escapeHtml(prev.schedule_start || '-')} · ${prev.self_paced === true ? '자기주도' : escapeHtml(String(prev.assigned_program || '-').replace('내벨업챌린지 Australia - ', '호주 ').replace('내벨업챌린지 - ', ''))})</span>` });
    }
    if (items.length === 0) return '';
    items.sort((a, b) => (String(b.t) > String(a.t) ? 1 : -1));
    return `
        <details style="margin-top:2px; padding-top:8px; font-size:12px; color:#64748b;">
            <summary style="cursor:pointer; color:#94a3b8; list-style:none;">이력 ${items.length}건 <i class="fas fa-chevron-down" style="font-size:10px;"></i></summary>
            ${items.slice(0, 10).map(i => `<div style="margin-top:6px;">${i.html}</div>`).join('')}
        </details>`;
}

async function stopSetFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    const g = (id) => document.getElementById(`${id}_${kind}`);
    const stopKind = (g('stopKind') || {}).value || 'refund';
    const target = (g('stopTarget') || {}).value || kind;
    const requestedOn = (g('stopRequestedOn') || {}).value || _pauseTodayYmd();
    const amount = stopKind === 'dropped' ? 0 : (parseInt((g('stopAmount') || {}).value, 10) || 0);
    const reason = ((g('stopReason') || {}).value || '').trim();
    const notify = !!((g('stopNotify') || {}).checked);
    const targetLabel = target === 'both' ? '내벨업챌린지 + 스라첨삭' : target === 'correction' ? '스라첨삭' : '내벨업챌린지';
    const kindLabel = stopKind === 'dropped' ? '중도포기' : '환불';
    if (stopKind === 'refund' && amount <= 0 && !confirm('환불 금액이 0원입니다. 그대로 진행할까요? (중도포기면 종류를 바꿔주세요)')) return;
    if (!confirm(`${targetLabel}을(를) ${kindLabel} 처리합니다.\n요청일 ${_pauseKrDate(requestedOn)}부터 환불 대상 · 금액 ${amount.toLocaleString()}원\n\n저장하는 순간 해당 상품의 알림·자동 처리가 멈추고, 요청일 이후 제출 안 한 첨삭 회차는 닫힙니다.\n${notify ? '환불 안내 알림톡을 요청합니다(템플릿 등록 전이면 발송되지 않음).' : '알림톡은 보내지 않습니다.'}\n\n진행할까요?`)) return;
    try {
        await supabaseAPI.rpc('service_stop_set', { p_app_id: app.id, p_kind: stopKind, p_target: target, p_amount: amount, p_reason: reason || null, p_requested_on: requestedOn, p_notify: notify, p_by: _pauseAdminName() });
        alert(`✅ ${kindLabel} 처리되었습니다. (개별분석 내용을 고치지 않았다면 아래 저장 버튼은 누르지 않아도 됩니다)`);
        _manageForm = null;
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('service_stop_set error:', e);
        alert(`❌ ${kindLabel} 처리 실패: ` + e.message);
    }
}

async function stopWithdrawFromModal(kind, entryId) {
    const app = currentManageApp; if (!app) return;
    if (!confirm('환불·중도포기를 철회하고 진행중으로 되돌립니다.\n기록은 "철회됨"으로 남고, 날짜는 밀지 않습니다(그 사이 지난 과제는 그대로 지난 것). 알림톡은 보내지 않습니다.\n\n진행할까요?')) return;
    try {
        await supabaseAPI.rpc('service_stop_withdraw', { p_app_id: app.id, p_entry_id: entryId, p_by: _pauseAdminName() });
        alert('✅ 철회되었습니다. 진행중으로 돌아갔습니다.');
        _manageForm = null;
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('service_stop_withdraw error:', e);
        alert('❌ 철회 실패: ' + e.message);
    }
}

async function stopPaidFromModal(kind, entryId, paid) {
    const app = currentManageApp; if (!app) return;
    try {
        await supabaseAPI.rpc('service_stop_mark_paid', { p_app_id: app.id, p_entry_id: entryId, p_paid: !!paid, p_by: _pauseAdminName() });
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('service_stop_mark_paid error:', e);
        alert('❌ 입금 표시 실패: ' + e.message);
    }
}

// 블록 2개만 다시 그린다(폼의 다른 입력은 그대로).
function _rerenderPauseBlocks() {
    const app = currentManageApp; if (!app) return;
    if (typeof mgCloseMenus === 'function') mgCloseMenus();
    for (const kind of ['challenge', 'correction']) {
        const wrap = document.getElementById('pauseBlockWrap_' + kind);
        if (wrap) wrap.innerHTML = renderPauseBlockCard(app, kind);
        if (_analysisEditing && document.getElementById('pauseUndoWrap_' + kind)) _loadPauseUndoCheck(kind);
    }
}

// 정지·재개·취소 뒤: 신청서를 다시 읽고 블록만 갱신(개별분석 탭 유지, 수정 모드 유지).
async function _refreshPauseBlocks(appId) {
    const fresh = await supabaseAPI.getById('applications', appId);
    if (fresh) currentManageApp = fresh;
    _rerenderPauseBlocks();
    _injectPauseNotes(currentManageApp);
    _syncShiftedDateFields(currentManageApp);
}

// 정지 등록·재개로 서버가 밀어 둔 날짜(자기주도 종료일·첨삭 종료일·연장 시작/종료일)를 폼 칸에 되비추고,
// 자동 계산 종료일은 밀린 일수를 넣어 다시 계산한다 — 수정 모드에서 저장할 때 옛 값으로 덮어쓰지 않도록.
function _syncShiftedDateFields(app) {
    if (!app) return;
    const put = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
    put('self_paced_end_date', app.self_paced_end_date);
    put('correction_end_date', app.correction_end_date);
    put('extension_start_date', app.extension_start_date);
    put('extension_end_date', app.extension_end_date);
    if (typeof calculateModalEndDate === 'function') calculateModalEndDate();
}

// 취소 아닌 정지 항목 중 정지 시작일이 fromYmd 이후인 것들의 밀린 일수 합(무기한은 0 — 재개 때 서버가 민다).
//   종료일 자동 계산(calculateModalEndDate)이 "시작일 + 기간"에 더한다. 정지 이력 없으면 0.
function _pauseShiftDaysFrom(app, kind, fromYmd) {
    if (!app || !fromYmd) return 0;
    return getPauseEntries(app, kind)
        .filter(e => e.status !== 'canceled' && e.paused_from >= fromYmd && e.shift_days != null && e.shift_days !== '')
        .reduce((s, e) => s + Number(e.shift_days), 0);
}

// 규칙 1: 정지 이력(취소 제외)이 있으면 새 시작일은 가장 이른 정지 시작일보다 앞이어야 한다. 아니면 거절 문구, 괜찮으면 null.
function _pauseStartGuardMsg(app, kind, newStartYmd, label) {
    if (!app || !newStartYmd) return null;
    const froms = getPauseEntries(app, kind).filter(e => e.status !== 'canceled').map(e => e.paused_from).sort();
    if (froms.length === 0) return null;
    if (newStartYmd < froms[0]) return null;
    return `⚠️ ${label}은 정지 시작일(${_pauseKrDate(froms[0])})보다 앞 날짜로만 바꿀 수 있습니다.\n처음부터 다시 시작하려면 리셋을 쓰세요.`;
}

// 열린 정지(진행 중·예약)가 있는가 — 종류별
function _hasOpenPause(app, kind) {
    return getPauseEntries(app, kind).some(e => e.status === 'open');
}

// 규칙 4: 열린 정지를 전부 종료 처리한 새 이력 배열(첨삭 해제 때). 서버 밀기 되돌림 없음(첨삭 날짜가 함께 지워지므로).
function _closedPauseEntries(entries, note) {
    const now = new Date().toISOString();
    return (entries || []).map(e => e.status === 'open'
        ? Object.assign({}, e, { status: 'canceled', canceled_at: now, canceled_by: _pauseAdminName(), note: ((e.note ? e.note + ' · ' : '') + note) })
        : e);
}

// 무기한 정지가 진행 중인가(open, resume_on 없음, 오늘 ≥ 정지 시작일)
function _hasIndefinitePause(app, kind) {
    const a = getActivePause(app, kind);
    return !!a && !a.resume_on;
}

// 규칙 3: 무기한 정지 중이면 손으로 넣는 날짜 칸 아래 안내 한 줄(재개일을 정하면 서버가 같이 민다).
function _injectPauseNotes(app) {
    const spec = [['self_paced_end_date', 'challenge'], ['correction_end_date', 'correction'], ['extension_end_date', 'correction']];
    for (const [id, kind] of spec) {
        const el = document.getElementById(id); if (!el) continue;
        const noteId = 'pauseNote_' + id;
        const old = document.getElementById(noteId); if (old) old.remove();
        if (!_hasIndefinitePause(app, kind)) continue;
        const note = document.createElement('div');
        note.id = noteId;
        note.style.cssText = 'font-size:12px; color:#ea580c; margin-top:6px;';
        note.innerHTML = '<i class="fas fa-pause-circle"></i> 무기한 정지 중입니다. 재개일을 정하면 이 날짜도 같이 밀립니다(정지 전 기준으로 입력).';
        el.insertAdjacentElement('afterend', note);
    }
}

function _renderPauseBlock(app, kind, label) {
    const active = getActivePause(app, kind);
    const scheduled = getScheduledPause(app, kind);
    const entries = getPauseEntries(app, kind).slice().reverse();
    const today = _pauseTodayYmd();
    const inputStyle = 'width:100%; box-sizing:border-box; padding:10px 12px; border:none; border-radius:8px; background:#eef1f5; font-family:\'Pretendard\'; font-size:14px;';
    const chip = (text, color, bg) => `<span style="display:inline-flex; align-items:center; gap:6px; padding:6px 14px; border-radius:20px; font-size:13px; font-weight:600; background:${bg}; color:${color};">${text}</span>`;
    let body = '';

    if (active) {
        const until = active.resume_on ? `재개 예정 ${_pauseKrDate(active.resume_on)}` : '무기한(재개일 미정)';
        const btnStyle = (bg) => `padding:8px 20px; background:${bg}; color:white; border:none; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600;`;
        const ghostStyle = 'padding:8px 16px; border:1px solid #d1d5db; background:white; color:#475569; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600;';
        let editor = '';
        if (_analysisEditing && !active.resume_on) {
            // 무기한 → 재개일 지정
            editor = `
            <div style="padding:14px; background:#f8fafc; border-radius:10px;">
                <label style="display:block; font-size:13px; font-weight:600; color:#475569; margin-bottom:6px;">재개일 (정지 시작일 ${_pauseKrDate(active.paused_from)}과 같은 요일)</label>
                <input type="date" id="pauseResumeOn_${kind}" value="${_pauseNextSameWeekday(active.paused_from)}" min="${active.paused_from}" step="7" form="__pause_no_form" style="${inputStyle}">
                <div style="display:flex; justify-content:flex-end; margin-top:10px;">
                    <button type="button" onclick="pauseResumeFromModal('${kind}')" style="${btnStyle('#7c3aed')}"><i class="fas fa-play"></i> 재개</button>
                </div>
            </div>`;
        } else if (_analysisEditing) {
            // 재개일 → 다른 재개일 / 무기한 (4단계)
            editor = `
            <div style="padding:14px; background:#f8fafc; border-radius:10px;">
                <label style="display:block; font-size:13px; font-weight:600; color:#475569; margin-bottom:6px;">재개일 변경 (정지 시작일 ${_pauseKrDate(active.paused_from)}과 같은 요일, 오늘 이후)</label>
                <input type="date" id="pauseResumeOn_${kind}" value="${active.resume_on}" min="${active.paused_from}" step="7" form="__pause_no_form" style="${inputStyle}">
                <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:10px; flex-wrap:wrap;">
                    <button type="button" onclick="pauseIndefiniteFromModal('${kind}')" style="${ghostStyle}"><i class="fas fa-infinity"></i> 무기한으로 전환</button>
                    <button type="button" onclick="pauseRescheduleFromModal('${kind}')" style="${btnStyle('#7c3aed')}"><i class="fas fa-calendar-alt"></i> 재개일 변경</button>
                </div>
            </div>`;
        }
        // 되돌리기(4단계): 서버 판정(schedule_pause_undo_check) 결과로 채움 — _loadPauseUndoCheck
        const undoWrap = _analysisEditing ? `<div id="pauseUndoWrap_${kind}" style="margin-top:10px; font-size:12px; color:#94a3b8;"><i class="fas fa-spinner fa-spin"></i> 되돌리기 가능 여부 확인 중…</div>` : '';
        body = `
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
                ${chip(`<i class="fas fa-pause-circle"></i> 정지 중 · ${_pauseKrDate(active.paused_from)}부터`, '#ea580c', '#ffedd5')}
                <span style="font-size:13px; color:#475569;">${until}</span>
            </div>
            ${editor}
            ${undoWrap}`;
    } else if (scheduled) {
        body = `
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                ${chip(`<i class="fas fa-clock"></i> 정지 예약 · ${_pauseKrDate(scheduled.paused_from)} ~ ${scheduled.resume_on ? _pauseKrDate(scheduled.resume_on) : '무기한'}`, '#b45309', '#fef3c7')}
                ${_analysisEditing ? `<button type="button" onclick="pauseCancelFromModal('${kind}')" style="padding:6px 14px; border:1px solid #d1d5db; background:white; border-radius:8px; cursor:pointer; font-size:12px;">예약 취소</button>` : ''}
            </div>`;
    } else if (!_analysisEditing) {
        body = `<div style="font-size:13px; color:#94a3b8; padding:4px 0;">정지 없음</div>`;
    } else {
        body = `
            <div style="padding:14px; background:#f8fafc; border-radius:10px;">
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                    <div>
                        <label style="display:block; font-size:13px; font-weight:600; color:#475569; margin-bottom:6px;">정지 시작일</label>
                        <input type="date" id="pauseFrom_${kind}" value="${today}" min="${_pauseLastSundayYmd()}" max="${ymdAddDays(today, 180)}" form="__pause_no_form" style="${inputStyle}">
                    </div>
                    <div>
                        <label style="display:block; font-size:13px; font-weight:600; color:#475569; margin-bottom:6px;">재개일 <span style="font-weight:400; color:#94a3b8;">(비우면 무기한)</span></label>
                        <input type="date" id="pauseResumeOn_${kind}" value="" form="__pause_no_form" style="${inputStyle}">
                    </div>
                </div>
                <div style="margin-top:10px;">
                    <input type="text" id="pauseNote_${kind}" placeholder="메모 (선택) — 예: 여행, 시험 연기" form="__pause_no_form" style="${inputStyle}">
                </div>
                <div style="display:flex; justify-content:flex-end; margin-top:10px;">
                    <button type="button" onclick="pauseSetFromModal('${kind}')" style="padding:8px 20px; background:#ea580c; color:white; border:none; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600;"><i class="fas fa-pause"></i> 정지</button>
                </div>
            </div>`;
    }

    const history = entries.length === 0 ? '' : `
        <details style="margin-top:8px; font-size:12px; color:#64748b;">
            <summary style="cursor:pointer; color:#94a3b8;">정지 이력 ${entries.length}건</summary>
            ${entries.slice(0, 5).map(e => {
                const st = e.status === 'canceled' ? (e.undone_at ? '되돌림' : '취소') : e.status === 'resumed' ? '재개됨' : (e.resume_on ? '정지(재개일 지정)' : '정지(무기한)');
                const resched = e.rescheduled_at ? ` · 재개일 변경(${e.prev_resume_on ? _pauseKrDate(e.prev_resume_on) : '무기한'} → ${e.resume_on ? _pauseKrDate(e.resume_on) : '무기한'})` : '';
                return `<div>· ${_pauseKrDate(e.paused_from)} ~ ${e.resume_on ? _pauseKrDate(e.resume_on) : '미정'} — ${st}${(e.shift_days && e.status !== 'canceled') ? ` · ${e.shift_days}일 밀림` : ''}${resched}${e.note ? ` · ${escapeHtml(e.note)}` : ''}</div>`;
            }).join('')}
        </details>`;

    return body;   // 소제목·이력은 수강 관리 표(패널 제목·통합 이력)가 맡는다(2026-10-12)
}

async function pauseSetFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    const from = (document.getElementById(`pauseFrom_${kind}`) || {}).value;
    const resume = (document.getElementById(`pauseResumeOn_${kind}`) || {}).value || null;
    const note = ((document.getElementById(`pauseNote_${kind}`) || {}).value || '').trim();
    if (!from) { alert('정지 시작일을 입력하세요.'); return; }
    if (resume) {
        const diff = Math.round((ymdToUtcDate(resume) - ymdToUtcDate(from)) / 86400000);
        if (diff <= 0) { alert('재개일은 정지 시작일 뒤여야 합니다.'); return; }
        if (diff % 7 !== 0) { alert(`재개일은 정지 시작일과 같은 요일(7일 단위)이어야 합니다. 예: ${ymdAddDays(from, 7)}, ${ymdAddDays(from, 14)}`); return; }
    }
    const label = kind === 'challenge' ? '내벨업챌린지' : '스라첨삭';
    if (!confirm(`${label}을(를) ${_pauseKrDate(from)}부터 일시정지합니다.\n재개: ${resume ? _pauseKrDate(resume) : '무기한(나중에 재개 버튼으로)'}\n\n정지 안내 알림톡이 학생에게 바로 발송됩니다. 진행할까요?`)) return;
    try {
        await supabaseAPI.rpc('schedule_pause_set', { p_app_id: app.id, p_kind: kind, p_paused_from: from, p_resume_on: resume, p_note: note || null, p_by: _pauseAdminName() });
        alert('✅ 일시정지가 등록되었습니다.');
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('pause set error:', e);
        alert('❌ 정지 실패: ' + e.message);
    }
}

async function pauseResumeFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    const active = getActivePause(app, kind); if (!active) { alert('정지 중이 아닙니다.'); return; }
    const resume = (document.getElementById(`pauseResumeOn_${kind}`) || {}).value;
    if (!resume) { alert('재개일을 입력하세요.'); return; }
    const diff = Math.round((ymdToUtcDate(resume) - ymdToUtcDate(active.paused_from)) / 86400000);
    if (diff <= 0 || diff % 7 !== 0) { alert(`재개일은 정지 시작일(${_pauseKrDate(active.paused_from)})과 같은 요일(7일 단위)이어야 합니다.`); return; }
    if (!confirm(`${_pauseKrDate(resume)}부터 재개합니다. 정지 이후 일정이 ${diff}일 뒤로 밀립니다.\n재개 안내 알림톡은 재개 전날 10시(이미 지났으면 지금) 발송됩니다. 진행할까요?`)) return;
    try {
        // 서버는 schedule_pause_resume에 위임하고 되돌리기 기준(undo.after)도 같이 갱신한다(4단계).
        await supabaseAPI.rpc('schedule_pause_reschedule', { p_app_id: app.id, p_kind: kind, p_resume_on: resume, p_by: _pauseAdminName() });
        alert('✅ 재개일이 확정되었습니다.');
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('pause resume error:', e);
        alert('❌ 재개 실패: ' + e.message);
    }
}

async function pauseCancelFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    if (!confirm('예약된 정지를 취소합니다. 밀어 둔 날짜가 있으면 되돌립니다. 진행할까요?')) return;
    try {
        await supabaseAPI.rpc('schedule_pause_cancel', { p_app_id: app.id, p_kind: kind, p_by: _pauseAdminName() });
        alert('✅ 정지 예약이 취소되었습니다.');
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('pause cancel error:', e);
        alert('❌ 취소 실패: ' + e.message);
    }
}

// ===== 일시정지 4단계: 기간 수정(재개일 변경·무기한 전환) + 되돌리기 (2026-10-08) =====
// 서버: schedule_pause_reschedule(재개일|NULL) / schedule_pause_undo_check / schedule_pause_undo. 정지 시작일은 바꾸지 않는다.

// 지금 밀려 있는 일수(밀기 적용된 것만) → 새 재개일로 바꾸면 '더' 밀리는 일수(음수면 앞당김)
function _pauseRescheduleDelta(active, newResumeYmd) {
    const diff = Math.round((ymdToUtcDate(newResumeYmd) - ymdToUtcDate(active.paused_from)) / 86400000);
    const applied = active.shift_applied_at && active.shift_days != null ? Number(active.shift_days) : 0;
    return { diff, delta: diff - applied, applied };
}

// 종류별 "지금 저장된 종료일"(없으면 null): 내챌=자기주도 종료일 또는 종료일, 첨삭=연장 종료일 또는 지정 종료일
function _pauseKnownEndYmd(obj, kind) {
    if (!obj) return null;
    if (kind === 'challenge') return obj.self_paced_end_date || obj.schedule_end || null;
    return obj.extension_end_date || obj.correction_end_date || null;
}

// 재개일 변경 확인창 문구
function _pauseRescheduleConfirmMsg(app, kind, active, newResumeYmd) {
    const { delta } = _pauseRescheduleDelta(active, newResumeYmd);
    const lines = [`재개일 ${_pauseKrDate(active.resume_on)} → ${_pauseKrDate(newResumeYmd)}`];
    if (delta > 0) lines.push(`정지 이후 일정이 ${delta}일 더 밀립니다.`);
    else if (delta < 0) lines.push(`정지 이후 일정이 ${-delta}일 앞당겨집니다.`);
    else lines.push('밀린 일수는 그대로입니다.');
    const end = _pauseKnownEndYmd(app, kind);
    if (end && delta !== 0 && end >= active.paused_from) lines.push(`종료일 ${_pauseKrDate(end)} → ${_pauseKrDate(ymdAddDays(end, delta))}`);
    lines.push('', '재개 안내 알림톡은 새 재개일 전날 10시(이미 지났으면 지금) 발송됩니다. 진행할까요?');
    return lines.join('\n');
}

// 무기한 전환 확인창 문구
function _pauseIndefiniteConfirmMsg(app, kind, active) {
    const applied = active.shift_applied_at && active.shift_days != null ? Number(active.shift_days) : 0;
    const lines = [`재개일 ${_pauseKrDate(active.resume_on)}을(를) 지우고 무기한 정지로 바꿉니다.`];
    if (applied) {
        lines.push(`밀어 둔 ${applied}일을 되돌립니다(재개일을 다시 정하면 그때 밉니다).`);
        const end = _pauseKnownEndYmd(app, kind);
        if (end && end >= active.paused_from) lines.push(`종료일 ${_pauseKrDate(end)} → ${_pauseKrDate(ymdAddDays(end, -applied))}`);
    }
    lines.push('', '알림톡은 발송되지 않습니다. 진행할까요?');
    return lines.join('\n');
}

// 되돌리기 확인창 문구(항목의 undo.before 스냅샷 기준)
function _pauseUndoConfirmMsg(app, kind, entry) {
    const label = kind === 'challenge' ? '내벨업챌린지' : '스라첨삭';
    const before = entry && entry.undo && entry.undo.before;
    const lines = [`${label} 정지(${_pauseKrDate(entry.paused_from)}부터)를 없던 일로 되돌립니다.`];
    const endNow = _pauseKnownEndYmd(app, kind), endBefore = _pauseKnownEndYmd(before, kind);
    if (endBefore && endNow && endBefore !== endNow) lines.push(`종료일 ${_pauseKrDate(endNow)} → ${_pauseKrDate(endBefore)}`);
    else lines.push('밀어 둔 날짜가 있으면 정지 전 값으로 되돌립니다.');
    const n = Number(entry.reverted_rows || 0), m = Number(entry.deleted_reminders || 0);
    if (n) lines.push(`미확정으로 돌렸던 과제 ${n}개를 원래대로 되돌립니다.`);
    if (m) lines.push(`지웠던 회차 알림 기록 ${m}건을 복구합니다(중복 발송 방지).`);
    lines.push('', '알림톡은 발송되지 않습니다 — 학생에게 직접 안내하세요. 진행할까요?');
    return lines.join('\n');
}

// 되돌리기 불가 사유 표시 HTML
function _pauseUndoBlockedHtml(reasons) {
    const list = (reasons || []).map(r => `<div>· ${escapeHtml(String(r))}</div>`).join('');
    return `<div style="font-size:12px; color:#94a3b8; line-height:1.6;"><i class="fas fa-undo"></i> 되돌리기 불가 — 변화가 있어 자동으로 되돌릴 수 없습니다. 필요하면 수동 처리를 요청하세요.${list}</div>`;
}

// 블록을 그린 뒤 서버에 되돌리기 가능 여부를 물어 버튼 또는 사유를 채운다.
async function _loadPauseUndoCheck(kind) {
    const app = currentManageApp; if (!app) return;
    const wrap = document.getElementById('pauseUndoWrap_' + kind); if (!wrap) return;
    try {
        const res = await supabaseAPI.rpc('schedule_pause_undo_check', { p_app_id: app.id, p_kind: kind });
        const stillThere = document.getElementById('pauseUndoWrap_' + kind);
        if (!stillThere || !_analysisEditing) return;
        if (res && res.ok) {
            stillThere.innerHTML = `
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                    <span style="font-size:12px; color:#64748b;">등록 뒤 제출·날짜 변화가 없어 <b>정지 전 상태로 정확히 되돌릴 수 있습니다</b>(알림톡 없음).</span>
                    <button type="button" onclick="pauseUndoFromModal('${kind}')" style="padding:6px 14px; border:1px solid #fca5a5; background:#fff1f2; color:#b91c1c; border-radius:8px; cursor:pointer; font-size:12px; font-weight:600;"><i class="fas fa-undo"></i> 되돌리기</button>
                </div>`;
        } else {
            stillThere.innerHTML = _pauseUndoBlockedHtml(res && res.reasons);
        }
    } catch (e) {
        console.error('pause undo check error:', e);
        const w = document.getElementById('pauseUndoWrap_' + kind);
        if (w) w.innerHTML = `<div style="font-size:12px; color:#94a3b8;">되돌리기 가능 여부를 확인하지 못했습니다: ${escapeHtml(e.message || '')}</div>`;
    }
}

async function pauseRescheduleFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    const active = getActivePause(app, kind); if (!active || !active.resume_on) { alert('재개일이 있는 정지가 아닙니다.'); return; }
    const resume = (document.getElementById(`pauseResumeOn_${kind}`) || {}).value;
    if (!resume) { alert('새 재개일을 입력하세요.'); return; }
    if (resume === active.resume_on) { alert('재개일이 지금과 같습니다.'); return; }
    const { diff } = _pauseRescheduleDelta(active, resume);
    if (diff <= 0 || diff % 7 !== 0) { alert(`재개일은 정지 시작일(${_pauseKrDate(active.paused_from)})과 같은 요일(7일 단위)이어야 합니다.`); return; }
    if (resume < _pauseTodayYmd()) { alert('재개일은 오늘 이후여야 합니다.'); return; }
    if (!confirm(_pauseRescheduleConfirmMsg(app, kind, active, resume))) return;
    try {
        await supabaseAPI.rpc('schedule_pause_reschedule', { p_app_id: app.id, p_kind: kind, p_resume_on: resume, p_by: _pauseAdminName() });
        alert('✅ 재개일이 변경되었습니다.');
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('pause reschedule error:', e);
        alert('❌ 재개일 변경 실패: ' + e.message);
    }
}

async function pauseIndefiniteFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    const active = getActivePause(app, kind); if (!active || !active.resume_on) { alert('재개일이 있는 정지가 아닙니다.'); return; }
    if (!confirm(_pauseIndefiniteConfirmMsg(app, kind, active))) return;
    try {
        await supabaseAPI.rpc('schedule_pause_reschedule', { p_app_id: app.id, p_kind: kind, p_resume_on: null, p_by: _pauseAdminName() });
        alert('✅ 무기한 정지로 바뀌었습니다.');
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('pause indefinite error:', e);
        alert('❌ 무기한 전환 실패: ' + e.message);
    }
}

async function pauseUndoFromModal(kind) {
    const app = currentManageApp; if (!app) return;
    const active = getActivePause(app, kind); if (!active) { alert('정지 중이 아닙니다.'); return; }
    if (!confirm(_pauseUndoConfirmMsg(app, kind, active))) return;
    try {
        await supabaseAPI.rpc('schedule_pause_undo', { p_app_id: app.id, p_kind: kind, p_by: _pauseAdminName() });
        alert('✅ 정지 전 상태로 되돌렸습니다. 학생에게 직접 안내해 주세요.');
        await _refreshPauseBlocks(app.id);
    } catch (e) {
        console.error('pause undo error:', e);
        alert('❌ 되돌리기 실패: ' + e.message);
    }
}

// ================================================
// 재시작(수강 2) — 관리창 (2026-10-16)
//   · 수강 관리 표에 "재시작" 줄: 끝난(또는 중도포기) 수강 1 신청서에만. [수강 2 허용] / [허용 취소]
//   · 개별분석 폼: 수강 2면 첨삭 '새로/다시' 선택 + 수강 1 첨삭 현황(12세션 중 N개) + 가격 10만/30만
//   · 첨삭 '다시'(또는 수강 1 첨삭 기록이 있는데 '새로'): restart_correction_archive RPC로 옛 기록 보관 이동
// ================================================
function _restartEligibleRow(app) {
    if (!app || (typeof isRestartApp === 'function' && isRestartApp(app))) return false;
    if (app.application_type && app.application_type !== 'challenge') return false;
    if (app.deposit_confirmed_by_admin !== true || app.deleted === true || !app.schedule_start) return false;
    if (app.course_track === 'australia' || String(app.assigned_program || '').includes('Australia')) return false;
    const stop = getActiveStop(app, 'challenge');
    if (stop && stop.kind !== 'dropped') return false;
    if (app.superseded_by) return true;   // 이미 수강 2가 생김 → 상태만 표시
    const live = getAppLiveStatus(app);
    return !!(stop && stop.kind === 'dropped') || !!(live && (live.key === 'ended' || live.key === 'completed' || live.key === 'finished'));
}

function _mgRestartRow(app) {
    if (!_restartEligibleRow(app)) return '';
    let chip, summary = '', actions = [];
    if (app.superseded_by) {
        chip = { bg: '#e7dce7', color: '#5b4a7d', label: '수강 2 진행' };
        summary = '이 수강을 이어받은 수강 2 신청서가 있어요 · <a href="application-detail.html?id=' + app.superseded_by + '" target="_blank" style="color:#7c3aed;">수강 2 신청서 보기</a>';
    } else if (app.restart_allowed_at) {
        chip = { bg: '#dcfce7', color: '#15803d', label: '허용됨' };
        summary = _pauseKrDate(String(app.restart_allowed_at).slice(0, 10)) + ' 허용 · 학생이 신청서를 쓰면 수강 2가 생겨요';
        actions.push({ id: 'restart_revoke', label: '허용 취소', icon: 'fa-times', danger: true });
    } else if (app.restart_requested_at) {
        chip = { bg: '#fef3c7', color: '#b45309', label: '요청 접수' };
        const mats = Array.isArray(app.restart_materials) && app.restart_materials.length ? ' · 교재: ' + app.restart_materials.map(escapeHtml).join(', ') : '';
        summary = _pauseKrDate(String(app.restart_requested_at).slice(0, 10)) + ' 요청' + mats;
        actions.push({ id: 'restart_allow', label: '수강 2 허용', icon: 'fa-redo' });
    } else {
        chip = { bg: '#f1f5f9', color: '#64748b', label: '대상' };
        summary = '학생 요청은 없음 · 카톡으로 요청받았으면 바로 허용할 수 있어요';
        actions.push({ id: 'restart_allow', label: '수강 2 허용', icon: 'fa-redo' });
    }
    const chipHtml = '<span style="display:inline-flex; align-items:center; gap:5px; padding:4px 11px; border-radius:20px; font-size:12px; font-weight:600; background:' + chip.bg + '; color:' + chip.color + '; white-space:nowrap;">' + chip.label + '</span>';
    const menuBtn = actions.length
        ? '<button type="button" id="mgBtn_restart" onclick="mgToggleMenu(\'restart\')" aria-haspopup="menu" aria-expanded="false" style="padding:7px 12px; border:none; border-radius:8px; background:#f3f4f5; color:#334155; font-size:13px; font-weight:600; cursor:pointer; white-space:nowrap;">관리 <i class="fas fa-chevron-down" style="font-size:10px; margin-left:4px;"></i></button>'
          + '<div id="mgMenu_restart" role="menu" style="display:none; position:absolute; right:0; top:calc(100% + 6px); min-width:200px; background:#fff; border-radius:12px; box-shadow:0 12px 32px rgba(25,28,29,0.14); padding:6px; z-index:50;">'
          + actions.map(a => '<button type="button" role="menuitem" onclick="mgAction(\'restart\',\'' + a.id + '\')" style="display:flex; align-items:center; gap:10px; width:100%; text-align:left; padding:9px 12px; border:none; border-radius:8px; background:transparent; cursor:pointer; font-size:13.5px; color:' + (a.danger ? '#a53b22' : '#1e293b') + ';"><i class="fas ' + a.icon + '" style="width:14px; color:' + (a.danger ? '#a53b22' : '#7c3aed') + ';"></i>' + a.label + '</button>').join('')
          + '</div>'
        : '';
    return '<div style="display:flex; align-items:center; gap:14px; padding:12px 0; border-top:1px dashed #eef1f5;">'
        + '<div style="width:110px; flex-shrink:0; font-size:14px; font-weight:700; color:#1e293b;">재시작</div>'
        + '<div style="flex:1; display:flex; align-items:center; gap:10px; flex-wrap:wrap; min-width:0;">' + chipHtml + '<span style="font-size:12.5px; color:#475569;">' + summary + '</span></div>'
        + '<div style="position:relative; flex-shrink:0;">' + menuBtn + '</div>'
        + '</div>';
}

async function _mgRestartAction(id) {
    const app = currentManageApp; if (!app) return;
    const by = _pauseAdminName();
    if (id === 'restart_revoke') {
        _mgDialog({ title: '수강 2 허용 취소', danger: true, confirmLabel: '허용 취소',
            body: '<p style="margin:0; font-size:14px; color:#1e293b;">학생의 신청서 작성 문을 다시 닫습니다.</p><p style="margin:6px 0 0; font-size:12.5px; color:#64748b;">이미 수강 2 신청서를 제출했으면 취소되지 않아요.</p>',
            onConfirm: async () => {
                const fresh = await supabaseAPI.getById('applications', app.id);
                if (fresh && fresh.superseded_by) throw new Error('이미 수강 2 신청서가 제출돼 취소할 수 없어요.');
                await supabaseAPI.patch('applications', app.id, { restart_allowed_at: null, restart_allowed_by: null });
            },
            toast: '수강 2 허용을 취소했어요' });
        return;
    }
    if (id !== 'restart_allow') return;

    // 경고 재료: 종료 후 2년 · 수강 1 첨삭 진행 중 · 첨삭 제출 현황
    const todayYmd = _pauseTodayYmd();
    const endYmd = [app.schedule_end, app.self_paced_end_date].filter(v => typeof v === 'string' && v.length >= 10).map(v => v.slice(0, 10)).sort().slice(-1)[0] || null;
    let over2y = false;
    if (endYmd) { const d = new Date(endYmd + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() + 2); over2y = todayYmd > d.toISOString().slice(0, 10); }
    const corr = app.correction_enabled ? getCorrectionStatus(app) : null;
    const corrRunning = !!(corr && (corr.key === 'active' || corr.key === 'ext_active' || corr.key === 'paused'));
    let summary = null;
    try { if (app.user_id) summary = await supabaseAPI.rpc('restart_correction_summary', { p_user_id: app.user_id }); } catch (e) { console.warn('첨삭 현황 조회 실패(무시):', e); }
    const s = summary || {};
    const warn = [];
    if (over2y) warn.push('지난 수강 종료가 2년을 넘었어요(방침: 2년 이내). 그래도 허용할지 확인하세요.');
    if (corrRunning) warn.push('수강 1 첨삭이 아직 진행 중이에요' + (corr && corr.label ? ' (' + corr.label + ')' : '') + '. 반 이하 했으면 수강 2에서 "다시", 반 이상이면 첨삭 끝난 뒤 시작일을 잡아요.');
    if (!app.restart_requested_at) warn.push('학생의 카드 요청 기록이 없어요. 카톡으로 받은 요청이면 그대로 진행하세요.');
    const corrLine = app.correction_enabled || s.has_rows
        ? '<div style="font-size:13px; color:#1e293b; margin-bottom:6px;">수강 1 첨삭: <b>12세션 중 ' + (s.sessions_1_12 != null ? s.sessions_1_12 : '?') + '개</b> 제출' + (s.sessions_13_24 ? ' · 연장 ' + s.sessions_13_24 + '개' : '') + (s.archived_batches ? ' · 보관 이력 ' + s.archived_batches + '건' : '') + '</div>'
        : '<div style="font-size:13px; color:#1e293b; margin-bottom:6px;">수강 1 첨삭: 없음 → 수강 2에서 "새로"(+20만) 가능</div>';
    const mats = Array.isArray(app.restart_materials) && app.restart_materials.length ? app.restart_materials.map(escapeHtml).join(', ') : '없음';
    const dlg = { title: '수강 2(재시작) 허용', confirmLabel: '허용',
        body: '<p style="margin:0 0 10px; font-size:14px; color:#1e293b;">학생이 <b>새 신청서</b>를 쓸 수 있게 문을 엽니다. 수강 1 기록은 그대로 남고, 수강 2는 1주차부터 새 판이에요.</p>'
            + corrLine
            + '<div style="font-size:13px; color:#1e293b; margin-bottom:6px;">실물 교재 요청: ' + mats + '</div>'
            + '<div style="font-size:12.5px; color:#64748b; margin-bottom:6px;">가격은 개별분석 저장 때 자동으로 보증금 10만원(첨삭 새로 +20만). 계약서는 재시작용이 기본 추천.</div>'
            + (warn.length ? '<div style="background:#fef3c7; color:#92400e; border-radius:8px; padding:10px 12px; font-size:12.5px; line-height:1.6;">' + warn.map(w => '⚠️ ' + escapeHtml(w)).join('<br>') + '</div>' : ''),
        onConfirm: async () => {
            const fresh = await supabaseAPI.getById('applications', app.id);
            if (fresh && fresh.superseded_by) throw new Error('이미 수강 2 신청서가 있어요.');
            await supabaseAPI.patch('applications', app.id, { restart_allowed_at: new Date().toISOString(), restart_allowed_by: by });
            // 허용은 끝났다 — 여기서부터 실패해도 창을 다시 열지 않는다. 재수강 안내 알림톡(50255) 결과는 토스트 문구로.
            // 같은 신청서로 이미 보낸 적이 있으면(취소 뒤 재허용) 알림톡 함수가 건너뛴다(skipped).
            const noti = app.phone
                ? await sendKakaoAlimTalk('restart_allowed', { name: app.name, phone: app.phone, app_id: app.id })
                : { success: false, error: '전화번호 없음' };
            dlg.toast = !noti || !noti.success
                ? '수강 2는 허용됐지만 알림톡이 안 나갔어요(' + ((noti && noti.error) || '실패') + ') — 카톡으로 직접 안내하세요'
                : noti.skipped
                    ? '수강 2를 허용했어요 — 재수강 안내는 전에 이미 보내서 다시 보내지 않았어요'
                    : '수강 2를 허용했어요 — 재수강 안내 알림톡 발송';
        },
        toast: '수강 2를 허용했어요 — 학생 대시보드에 "신청서 작성하기"가 열려요' };
    _mgDialog(dlg);
}

// ================================================
// 리셋 — 같은 신청서 안에서 학습 기록을 숨기고(꼬리표 교체) 새 시작일로 되감기 (2026-10-18)
//   · 수강 관리 표 "리셋" 줄: 입금 확인된 챌린지 신청서면 진행 중·종료 모두. [리셋] / [되돌리기](가장 최근 1건)
//   · 첨삭은 창이 판단: 1차 제출 회차 0~5회 → 처음부터(보관 이동 + 새 첨삭 시작일 칸), 6회 이상 → 그대로
//   · 서버 함수 enrollment_reset / enrollment_reset_undo 가 한 트랜잭션으로 처리. 성공 뒤 개별분석 탭 전체를 다시 그린다(옛 폼 값 저장 방지).
//   · 리셋 알림톡은 템플릿 승인 번호가 들어온 뒤 연결(그 전엔 호출 안 함).
// ================================================
function _resetEntries(app) {
    let raw = app && app.reset_history;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (e) { raw = []; } }
    return Array.isArray(raw) ? raw : [];
}
function _resetLiveEntries(app) { return _resetEntries(app).filter(e => e && !e.undone_at); }
function _resetLastEntry(app) { const es = _resetEntries(app); return es.length ? es[es.length - 1] : null; }
function _isAustraliaApp(app) { return !!app && (app.course_track === 'australia' || String(app.assigned_program || '').includes('Australia')); }
function _ymdIsSunday(ymd) { const d = ymdToUtcDate(ymd); return !!d && d.getUTCDay() === 0; }
function _ymdNextSunday(fromYmd) { let d = fromYmd; for (let i = 0; i < 7; i++) { if (_ymdIsSunday(d)) return d; d = ymdAddDays(d, 1); } return d; }

// 리셋 자격: 챌린지 · 입금 확인 · 삭제 아님 · 수강 2로 넘어가지 않음 · 내챌/첨삭 환불 없음 · 예약 발송 없음 · 연장 진행/대기 아님
function _resetBlockReason(app) {
    if (!app) return '신청서 없음';
    if (app.application_type && app.application_type !== 'challenge') return '챌린지 신청서만';
    if (app.deposit_confirmed_by_admin !== true) return '입금 확인 전';
    if (app.deleted === true) return '삭제된 신청서';
    if (app.superseded_by) return '수강 2로 넘어간 신청서';
    if (getActiveStop(app, 'challenge')) return '내챌 환불·중도포기 상태(먼저 철회)';
    if (app.correction_enabled && getActiveStop(app, 'correction')) return '첨삭 환불 상태(먼저 철회)';
    if (app.analysis_alimtalk_scheduled_at) return '개별분석 예약 발송 대기(먼저 취소)';
    const corr = app.correction_enabled ? getCorrectionStatus(app) : null;
    if (corr && (corr.key === 'ext_active' || corr.key === 'ext_waiting')) return '첨삭 연장(13~24회차) 진행 중';
    return null;
}

function _mgResetRow(app) {
    if (!app || (app.application_type && app.application_type !== 'challenge') || app.deposit_confirmed_by_admin !== true || app.deleted === true) return '';
    const live = _resetLiveEntries(app), last = _resetLastEntry(app);
    const block = _resetBlockReason(app);
    const actions = [];
    if (!block) actions.push({ id: 'reset', label: '리셋', icon: 'fa-history', danger: true });
    if (last && !last.undone_at) actions.push({ id: 'reset_undo', label: '리셋 되돌리기', icon: 'fa-undo' });
    if (actions.length === 0 && live.length === 0) return '';
    const chipHtml = live.length
        ? '<span style="display:inline-flex; align-items:center; gap:5px; padding:4px 11px; border-radius:20px; font-size:12px; font-weight:600; background:#fef3c7; color:#b45309; white-space:nowrap;"><i class="fas fa-history"></i> 리셋 ' + live.length + '회</span>'
        : '<span style="font-size:12px; color:#94a3b8;">이력 없음</span>';
    let summary = '';
    if (last) {
        summary = _pauseKrDate(String(last.at || '').slice(0, 10)) + ' 리셋' + (last.undone_at ? ' → 되돌림' : '') + (last.reason ? ' · ' + escapeHtml(last.reason) : '');
    }
    if (block) summary += (summary ? ' · ' : '') + '<span style="color:#94a3b8;">리셋 불가: ' + escapeHtml(block) + '</span>';
    const menuBtn = actions.length
        ? '<button type="button" id="mgBtn_reset" onclick="mgToggleMenu(\'reset\')" aria-haspopup="menu" aria-expanded="false" style="padding:7px 12px; border:none; border-radius:8px; background:#f3f4f5; color:#334155; cursor:pointer; font-size:13px; font-weight:600; white-space:nowrap; transition:background .15s;" onmouseover="this.style.background=\'#e9ebee\'" onmouseout="this.style.background=\'#f3f4f5\'">관리 <i class="fas fa-chevron-down" style="font-size:11px; margin-left:4px; color:#64748b;"></i></button>'
          + '<div id="mgMenu_reset" role="menu" style="display:none; position:absolute; right:0; top:calc(100% + 6px); min-width:200px; background:#fff; border-radius:12px; box-shadow:0 12px 32px rgba(25,28,29,0.14); padding:6px; z-index:50;">'
          + actions.map(a => '<button type="button" role="menuitem" onclick="mgAction(\'reset\',\'' + a.id + '\')" style="display:flex; align-items:center; gap:10px; width:100%; text-align:left; padding:9px 12px; border:none; border-radius:8px; background:transparent; cursor:pointer; font-size:13.5px; color:' + (a.danger ? '#a53b22' : '#1e293b') + ';"><i class="fas ' + a.icon + '" style="width:14px; color:' + (a.danger ? '#a53b22' : '#7c3aed') + ';"></i>' + a.label + '</button>').join('')
          + '</div>'
        : '';
    return '<div style="display:flex; align-items:center; gap:14px; padding:12px 0; border-top:1px dashed #eef1f5;">'
        + '<div style="width:110px; flex-shrink:0; font-size:14px; font-weight:700; color:#1e293b;">리셋</div>'
        + '<div style="flex:1; display:flex; align-items:center; gap:10px; flex-wrap:wrap; min-width:0;">' + chipHtml + '<span style="font-size:12.5px; color:#475569;">' + summary + '</span></div>'
        + '<div style="position:relative; flex-shrink:0;">' + menuBtn + '</div>'
        + '</div>';
}

// 리셋·되돌리기 성공 뒤: 신청서를 다시 읽고 개별분석 탭 전체를 다시 그린다(옛 시작일이 폼에 남아 저장되는 사고 방지)
async function _resetReloadTab(appId) {
    const fresh = await supabaseAPI.getById('applications', appId);
    if (fresh) currentManageApp = fresh;
    _analysisEditing = false;
    if (typeof mgCloseMenus === 'function') mgCloseMenus();
    loadModalTab('analysis');
}

async function _mgResetAction(id) {
    const app = currentManageApp; if (!app) return;
    const by = _pauseAdminName();
    const inputStyle = 'width:100%; box-sizing:border-box; padding:10px 12px; border:none; border-radius:8px; background:#f3f4f5; font-family:\'Pretendard\'; font-size:14px; outline:none;';
    const field = (lbl, html, hint, wrapId) => `<div${wrapId ? ` id="${wrapId}"` : ''} style="margin-bottom:12px;"><label style="display:block; font-size:12.5px; font-weight:600; color:#475569; margin-bottom:6px;">${lbl}${hint ? ` <span style="font-weight:400; color:#94a3b8;">${hint}</span>` : ''}</label>${html}</div>`;

    if (id === 'reset_undo') {
        const last = _resetLastEntry(app); if (!last || last.undone_at) return;
        const prev = last.prev || {};
        const prevMode = prev.self_paced === true ? '자기주도' : (String(prev.assigned_program || '').replace('내벨업챌린지 Australia - ', '호주 ').replace('내벨업챌린지 - ', '') || '-');
        const prevEnd = prev.self_paced === true ? (prev.self_paced_end_date ? String(prev.self_paced_end_date).slice(0, 10) : '') : (prev.schedule_end || '');
        _mgDialog({ title: '리셋 되돌리기', danger: true, confirmLabel: '되돌리기',
            body: '<p style="margin:0 0 8px; font-size:14px; color:#1e293b;"><b>리셋 전 상태로 전부</b> 되돌립니다 — 학습 기록·일정·과정·첨삭 날짜' + (last.corr_batch ? '·첨삭 보관분' : '') + '·정지 이력·연습코스·주간체크 초안.</p>'
                + '<p style="margin:0 0 8px; font-size:12.5px; color:#64748b;">리셋 전 값: 시작일 ' + escapeHtml(prev.schedule_start || '-') + ' · ' + escapeHtml(prevMode) + (prevEnd ? ' (종료 ' + escapeHtml(prevEnd) + ')' : '') + (prev.correction_start_date ? ' · 첨삭 ' + escapeHtml(prev.correction_start_date) : '') + '</p>'
                + '<p style="margin:0; font-size:12.5px; color:#64748b;">리셋 뒤 새 기록이 생겼거나, 리셋 뒤 일시정지를 새로 걸었거나, 첨삭 켜짐/꺼짐을 바꿨으면 서버가 거절해요. 리셋 뒤 고친 개별분석 글·가격은 그대로예요.</p>',
            onConfirm: async () => {
                await supabaseAPI.rpc('enrollment_reset_undo', { p_app_id: app.id, p_by: by });
                await _resetReloadTab(app.id);
            },
            toast: '리셋을 되돌렸어요 — 리셋 전 상태로 복원' });
        return;
    }
    if (id !== 'reset') return;
    const block = _resetBlockReason(app);
    if (block) { _mgToast('리셋 불가: ' + block, true); return; }

    // 첨삭 이용 회차 수(1차 제출한 회차, 1~12) → 0~5 처음부터 / 6 이상 그대로. 서버 함수가 같은 기준으로 다시 판정한다.
    let used = null, corrAction = null;
    if (app.correction_enabled) {
        try { const s = await supabaseAPI.rpc('restart_correction_summary', { p_user_id: app.user_id }); used = Number(s && s.sessions_1_12) || 0; }
        catch (e) { _mgToast('첨삭 현황을 불러오지 못했어요: ' + (e.message || ''), true); return; }
        corrAction = used <= 5 ? 'restart' : 'keep';
    }
    const today = _pauseTodayYmd();
    const isAus = _isAustraliaApp(app);
    const curMode = app.self_paced === true ? 'selfpaced' : (String(app.assigned_program || '').includes('Standard') ? 'standard' : 'fast');
    const corrSp = !!app.correction_end_date;   // 첨삭 자기주도(종료일 지정)
    const liveCount = _resetLiveEntries(app).length;
    const tomorrow = ymdAddDays(today, 1);
    const defStart = curMode === 'selfpaced' ? tomorrow : _ymdNextSunday(tomorrow);
    const weeksOf = (m) => m === 'standard' ? 8 : (m === 'australia' ? (String(app.assigned_program || '').includes('Standard') ? 8 : 4) : 4);
    // 현재 선택 과정(호주는 고정). validate/onConfirm 시점에 읽는다.
    const modeNow = () => isAus ? 'australia' : ((document.querySelector('input[name="rs_mode"]:checked') || {}).value || curMode);
    const segBtn = (val, label) => `<label style="flex:1;"><input type="radio" name="rs_mode" value="${val}" ${val === curMode ? 'checked' : ''} style="display:none;"><span class="rs-seg" data-val="${val}" style="display:block; text-align:center; padding:9px 12px; border-radius:8px; cursor:pointer; font-size:13px; font-weight:600; color:#64748b;">${label}</span></label>`;
    const modeSeg = isAus
        ? `<div style="font-size:13px; color:#475569; margin-bottom:12px;">과정: <b>${escapeHtml(app.assigned_program || '호주')}</b> (호주 과정은 리셋 창에서 바꾸지 않아요)</div>`
        : field('과정', `<div id="rs_mode_seg" style="display:flex; gap:4px; background:#eef1f5; border-radius:10px; padding:4px;">${segBtn('fast', 'Fast (4주)')}${segBtn('standard', 'Standard (8주)')}${segBtn('selfpaced', '자기주도')}</div>`, '새 판의 과정');
    const practiceLine = isAus ? ''
        : (app.practice_enabled === true
            ? '<div style="font-size:13px; color:#475569; margin-bottom:12px;"><i class="fas fa-check" style="color:#15803d;"></i> 연습코스 켜져 있음 — 그대로 둡니다(시작 전 자유 연습 가능)</div>'
            : '<label style="display:flex; align-items:center; gap:8px; font-size:13px; color:#475569; cursor:pointer; margin-bottom:12px;"><input type="checkbox" id="rs_practice" checked> 연습코스 열어두기 <span style="color:#94a3b8;">(시작 전 자유 연습 · 리셋 연습코스 안내 알림톡이 따로 나가요)</span></label>');
    const corrLine = !app.correction_enabled ? ''
        : (corrAction === 'restart'
            ? '<div style="font-size:13px; color:#1e293b; margin-bottom:8px;">스라첨삭: <b>12회 중 ' + used + '회 이용</b> → <b>처음부터</b>(제출·피드백은 보관함으로, 12회 새로)</div>'
              + field('첨삭 시작일', `<input type="date" id="rs_corr_start" value="${defStart}" min="${tomorrow}" style="${inputStyle}">`, '보통 새 시작일과 같게')
              + (corrSp ? field('첨삭 종료일', `<input type="date" id="rs_corr_end" value="${ymdAddDays(defStart, 27)}" min="${ymdAddDays(defStart, 12)}" style="${inputStyle}">`, '첨삭 자기주도 · 시작일 12일 뒤 이후') : '')
            : '<div style="font-size:13px; color:#1e293b; margin-bottom:12px;">스라첨삭: <b>12회 중 ' + used + '회 이용</b> → <b>그대로</b>(6회 이상은 새로 드리지 않아요. 남은 회차를 미루려면 첨삭 [일시정지])</div>');
    const dlg = { title: '리셋 — 처음부터 다시', danger: true, confirmLabel: '리셋',
        body: '<p style="margin:0 0 10px; font-size:14px; color:#1e293b;">학습 기록이 학생 화면에서 사라지고 인증률이 0에서 다시 시작돼요. 기록은 보관되고 되돌릴 수 있어요. 열린 일시정지는 취소돼요.</p>'
            + (liveCount > 0 ? '<div style="background:#fef3c7; color:#92400e; border-radius:8px; padding:10px 12px; font-size:12.5px; margin-bottom:12px;">⚠️ 이 학생은 이미 리셋 ' + liveCount + '번(1인 1회 방침). 사유를 확인하고 진행하세요.</div>' : '')
            + modeSeg
            + field('새 시작일', `<input type="date" id="rs_start" value="${defStart}" min="${tomorrow}" style="${inputStyle}">`, curMode === 'selfpaced' ? '내일 이후 · 요일 자유' : '일요일만 · 내일 이후', 'rs_start_wrap')
            + field('종료일', `<input type="date" id="rs_sp_end" value="${ymdAddDays(defStart, 27)}" min="${ymdAddDays(defStart, 1)}" style="${inputStyle}">`, '자기주도 종료일 · 직접 입력', 'rs_sp_end_wrap')
            + '<div id="rs_end_preview" style="font-size:12.5px; color:#475569; margin:-4px 0 12px;"></div>'
            + corrLine
            + field('사유', `<input type="text" id="rs_reason" placeholder="예: 유학 연기로 1월 재시작 약속" style="${inputStyle}">`, '필수 · 이력에 남음')
            + practiceLine
            + '<p style="margin:0; font-size:12px; color:#94a3b8;">리셋 뒤 분석 글은 개별분석 탭 [AI 피드백 재생성]으로 새 과정에 맞춰 다시 만들 수 있어요(선택). 리셋 안내 알림톡이 바로 나가고, 시작 안내 알림톡은 새 날짜 전날 10시에 자동으로 나가요.</p>',
        validate: () => {
            const m = modeNow();
            const s = (document.getElementById('rs_start') || {}).value;
            if (!s) return '새 시작일을 입력하세요.';
            if (s < tomorrow) return '새 시작일은 내일 이후여야 합니다.';
            if (m !== 'selfpaced' && !_ymdIsSunday(s)) return '정규·호주 과정 시작일은 일요일이어야 합니다. 예: ' + _ymdNextSunday(s);
            if (m === 'selfpaced') { const e = (document.getElementById('rs_sp_end') || {}).value; if (!e) return '자기주도 종료일을 입력하세요.'; if (e <= s) return '종료일은 시작일 뒤여야 합니다.'; }
            if (corrAction === 'restart') {
                const cs = (document.getElementById('rs_corr_start') || {}).value;
                if (!cs) return '첨삭 시작일을 입력하세요.';
                if (cs < tomorrow) return '첨삭 시작일은 내일 이후여야 합니다.';
                if (corrSp) { const ce = (document.getElementById('rs_corr_end') || {}).value; if (!ce) return '첨삭 종료일을 입력하세요.'; if (ce < ymdAddDays(cs, 12)) return '첨삭 종료일은 시작일 12일 뒤 이후여야 합니다.'; }
            }
            if (!((document.getElementById('rs_reason') || {}).value || '').trim()) return '사유를 입력하세요.';
            return null;
        },
        onConfirm: async () => {
            const m = modeNow();
            const g = (i) => (document.getElementById(i) || {}).value || null;
            const r = await supabaseAPI.rpc('enrollment_reset', {
                p_app_id: app.id,
                p_new_start: g('rs_start'),
                p_reason: (g('rs_reason') || '').trim(),
                p_corr_start: corrAction === 'restart' ? g('rs_corr_start') : null,
                p_corr_end: (corrAction === 'restart' && corrSp) ? g('rs_corr_end') : null,
                p_sp_end: m === 'selfpaced' ? g('rs_sp_end') : null,
                p_open_practice: !!((document.getElementById('rs_practice') || {}).checked),
                p_by: by,
                p_mode: isAus ? null : m });
            // 리셋은 끝났다 — 여기서부터 실패해도 창을 다시 열지 않는다(두 번 누르면 두 번 리셋). 알림톡 결과는 토스트 문구로.
            const noti = await _resetNotify(app, r);
            dlg.toast = noti.ok ? '리셋했어요 — 새 시작일부터 새 판 · 리셋 안내 알림톡 발송' + (noti.practice ? ' (+연습코스 안내)' : '')
                : ('리셋은 됐지만 알림톡이 안 나갔어요(' + noti.err + ') — 카톡으로 직접 안내하세요');
            await _resetReloadTab(app.id);
        },
        toast: '리셋했어요 — 새 시작일부터 새 판' };
    _mgDialog(dlg);
    // 과정 세그먼트·날짜 연동: 선택에 따라 요일 안내·종료일 칸·미리보기. 새 시작일을 바꾸면 첨삭·종료일 기본값이 따라감(손대기 전까지).
    setTimeout(() => {
        const s = document.getElementById('rs_start'), c = document.getElementById('rs_corr_start'), ce = document.getElementById('rs_corr_end'), se = document.getElementById('rs_sp_end');
        const hint = document.querySelector('#rs_start_wrap label span'), spWrap = document.getElementById('rs_sp_end_wrap'), prev = document.getElementById('rs_end_preview');
        let cTouched = false, ceTouched = false, seTouched = false;
        if (c) c.addEventListener('input', () => { cTouched = true; });
        if (ce) ce.addEventListener('input', () => { ceTouched = true; });
        if (se) se.addEventListener('input', () => { seTouched = true; });
        const paint = () => {
            const m = modeNow();
            document.querySelectorAll('#rs_mode_seg .rs-seg').forEach(el => { const on = el.dataset.val === m; el.style.background = on ? '#fff' : 'transparent'; el.style.color = on ? '#1e293b' : '#64748b'; el.style.boxShadow = on ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'; });
            if (hint) hint.textContent = m === 'selfpaced' ? '내일 이후 · 요일 자유' : '일요일만 · 내일 이후';
            if (spWrap) spWrap.style.display = m === 'selfpaced' ? '' : 'none';
            if (prev && s) prev.textContent = (m === 'selfpaced' || !s.value) ? '' : ('종료일(자동): ' + ymdAddDays(s.value, weeksOf(m) * 7 - 1) + ' · ' + weeksOf(m) + '주');
        };
        const follow = () => { if (!s || !s.value) return; if (c && !cTouched) c.value = s.value; if (ce && !ceTouched) ce.value = ymdAddDays(s.value, 27); if (se && !seTouched) se.value = ymdAddDays(s.value, 27); paint(); };
        document.querySelectorAll('input[name="rs_mode"]').forEach(r => r.addEventListener('change', () => {
            const m = modeNow();
            if (s && m !== 'selfpaced' && s.value && !_ymdIsSunday(s.value)) s.value = _ymdNextSunday(s.value);   // 정규로 바꾸면 다음 일요일로
            follow();
        }));
        if (s) s.addEventListener('change', follow);
        paint();
        if (s) { try { s.focus(); } catch (e) { /* 무시 */ } }
    }, 60);
}

// 리셋 알림톡: ① 수강 리셋 안내(50256)는 리셋 성공 직후 전원, ② 리셋 연습코스 안내(50257)는 이 리셋에서 연습코스를 켠 학생(함수 반환 practice_opened)에게만.
// 되돌리기 때는 보내지 않는다. 실패해도 리셋은 유지되고 토스트로만 알린다. 반환 { ok, practice, err }.
async function _resetNotify(app, r) {
    const res = r || {};
    if (!app.phone) return { ok: false, practice: false, err: '전화번호 없음' };
    const mode = res.mode;
    const program = mode === 'standard' ? '내벨업챌린지 - Standard'
        : mode === 'fast' ? '내벨업챌린지 - Fast'
        : mode === 'selfpaced' ? '내벨업챌린지 - 자기주도'
        : (app.assigned_program || '내벨업챌린지');   // 호주: 과정 이름 그대로
    const base = { name: app.name, phone: app.phone, app_id: app.id, new_start: res.new_start };
    const a = await sendKakaoAlimTalk('schedule_reset', Object.assign({ program }, base));
    const wantPractice = res.practice_opened === true;
    const b = wantPractice ? await sendKakaoAlimTalk('schedule_reset_practice', base) : { success: true };
    const errs = [];
    if (!a || !a.success) errs.push('리셋 안내: ' + ((a && a.error) || '실패'));
    if (!b || !b.success) errs.push('연습코스 안내: ' + ((b && b.error) || '실패'));
    return { ok: errs.length === 0, practice: wantPractice && !!(b && b.success), err: errs.join(' / ') };
}

// 개별분석 폼: 첨삭 '새로/다시' 세그먼트
function setCorrectionMode(mode) {
    const input = document.getElementById('correction_mode'); if (!input) return;
    input.value = mode === 'again' ? 'again' : 'new';
    const on = (id, yes) => { const b = document.getElementById(id); if (!b) return; b.style.background = yes ? '#fff' : 'transparent'; b.style.color = yes ? '#1e293b' : '#64748b'; b.style.boxShadow = yes ? '0 1px 3px rgba(0,0,0,0.08)' : 'none'; };
    on('seg_corrmode_new', input.value === 'new'); on('seg_corrmode_again', input.value === 'again');
    calculateModalPrice();
}
function _syncCorrectionModeWrap() {
    const wrap = document.getElementById('correctionModeWrap'); if (!wrap) return;
    const on = document.getElementById('correction_enabled')?.value === 'true';
    wrap.style.display = on ? '' : 'none';
    if (on) _loadRestartCorrSummary();
}
async function _loadRestartCorrSummary() {
    const el = document.getElementById('restartCorrSummary'); if (!el || !currentManageApp) return;
    if (el.dataset.loaded === '1') return;
    try {
        const s = await supabaseAPI.rpc('restart_correction_summary', { p_user_id: currentManageApp.user_id, p_app_id: currentManageApp.id });   // p_app_id = 수강 2 신청서: 그 제출 시각보다 먼저 생긴 기록만 수강 1 기록으로(수강 2 자신의 일정표·제출물 제외, 2026-10-17)
        el.dataset.loaded = '1';
        if (!s || !s.has_rows) {
            el.innerHTML = '수강 1 첨삭 기록 없음 → <b>새로</b>(+200,000원)만 의미 있어요.';
            if (!currentManageApp.correction_mode) setCorrectionMode('new');
            return;
        }
        el.innerHTML = '수강 1 첨삭: <b>12세션 중 ' + (s.sessions_1_12 || 0) + '개 제출</b>' + (s.sessions_13_24 ? ' · 연장 ' + s.sessions_13_24 + '개' : '')
            + (s.busy ? ' · <span style="color:#b45309;">피드백 처리 중 ' + s.busy + '건(끝나야 보관 이동 가능)</span>' : '')
            + '<br>반 이하면 <b>다시</b>(0원), 반 이상이면 첨삭 없음 권장. 어느 쪽이든 저장할 때 수강 1 첨삭 기록은 보관함으로 옮겨져 테스트룸에서 사라져요(SQL로 되돌릴 수 있음).';
        if (!currentManageApp.correction_mode && (s.sessions_1_12 || 0) <= 6) setCorrectionMode('again');
    } catch (e) {
        el.textContent = '수강 1 첨삭 현황을 불러오지 못했어요: ' + (e.message || '');
    }
}
// 저장 직전: 수강 1 첨삭 기록이 있으면 보관함으로 옮긴다(다시·새로 공통). 확인 창 → RPC. 거부(처리 중)면 false.
async function _restartArchiveIfNeeded(app, correctionMode) {
    if (!app || !app.user_id) return true;
    let s = null;
    try { s = await supabaseAPI.rpc('restart_correction_summary', { p_user_id: app.user_id, p_app_id: app.id }); } catch (e) { alert('수강 1 첨삭 현황을 확인하지 못해 저장을 멈춥니다.\n\n' + (e.message || '')); return false; }
    if (!s || !s.has_rows) return true;
    if (s.busy) { alert('수강 1 첨삭 피드백이 처리 중인 제출이 ' + s.busy + '건 있어요. 끝난 뒤 다시 저장하세요.'); return false; }
    const ok = confirm('수강 1 첨삭 기록(12세션 중 ' + (s.sessions_1_12 || 0) + '개 제출)을 보관함으로 옮기고 첨삭을 처음부터 다시 시작합니다.\n\n학생 테스트룸에서는 지난 첨삭 기록이 보이지 않게 돼요(보관함에 남고 SQL로 되돌릴 수 있음).\n\n' + (correctionMode === 'again' ? '[다시] 0원' : '[새로] +200,000원') + ' 으로 진행할까요?');
    if (!ok) return false;
    try {
        const r = await supabaseAPI.rpc('restart_correction_archive', { p_user_id: app.user_id, p_from_app: app.restart_of || null, p_by: _pauseAdminName(), p_app_id: app.id });
        console.log('[restart] 첨삭 기록 보관 이동:', r);
        return true;
    } catch (e) {
        alert('첨삭 기록 보관 이동에 실패했습니다. 저장을 멈춥니다.\n\n' + (e.message || ''));
        return false;
    }
}
