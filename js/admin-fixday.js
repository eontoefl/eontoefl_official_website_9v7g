/**
 * 사이트 설정 › 픽스데이 (픽스데이 가격 분기, 2026-12-01)
 * ------------------------------------------------
 *  - 꺼짐: 자리 수 · 안내 글 주소(메인 한 줄의 화살표가 가는 블로그 글) → [픽스데이 시작]
 *          활성 픽스데이 계약서가 있고 주소가 https:// 일 때만 누를 수 있다(서버 fixday_start도 같은 것을 다시 확인).
 *  - 진행 중: 등록 N/자리 수(입금 확인 기준) · 입금 대기 · [픽스데이 종료하기](확인창)
 *  - 지난 픽스데이: 회차마다 시작일 · 끝난 날 · 등록 수
 *  - 상태·숫자는 모두 공개 조회 fixday_status() 하나(restart-shared.js fetchFixdayStatus).
 */

const FIXDAY_URL_RE = /^https:\/\/[^\s<>"']+$/;

async function loadFixdayTab() {
    const box = document.getElementById('fixdayContainer');
    if (!box) return;
    box.innerHTML = '<div style="padding:24px; color:#94a3b8; font-size:13px;">불러오는 중…</div>';
    const [st, contracts] = await Promise.all([
        fetchFixdayStatus(),
        supabaseAPI.query('contracts', { 'is_active': 'eq.true', 'contract_type': 'eq.fixday' }).catch(() => null)
    ]);
    if (!st) {
        box.innerHTML = '<div style="padding:24px; color:#a53b22; font-size:13px;">픽스데이 상태를 불러오지 못했어요. 새로고침해 주세요.</div>';
        return;
    }
    const contract = latestContractOfType(contracts || [], 'fixday');
    box.innerHTML = `
        <div style="max-width:520px; background:#fff; border-radius:16px; padding:22px 22px 20px; box-shadow:0 2px 20px rgba(25,28,29,0.05);">
            ${st.open ? _fixdayRunningHtml(st.current) : _fixdayStartHtml(contract)}
            ${_fixdayHistoryHtml(st)}
        </div>`;
    if (!st.open) _fixdaySyncStartButton(contract);
}

function _fixdayCardHead(running, sub) {
    return `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">
            <div>
                <div style="font-size:15px; font-weight:700; color:#1e293b;">이온토플 픽스데이</div>
                <div style="font-size:12px; color:#64748b; margin-top:4px;">${sub}</div>
            </div>
            <span style="flex-shrink:0; font-size:11px; font-weight:600; padding:3px 9px; border-radius:999px; ${running ? 'background:#efeaf7; color:#5b21b6;' : 'background:#f1f5f9; color:#64748b;'}">${running ? '진행 중' : '꺼짐'}</span>
        </div>`;
}

function _fixdayStartHtml(contract) {
    const contractLine = contract
        ? `<span style="color:#2f855a;"><i class="fas fa-check-circle"></i> 픽스데이 계약서: ${escapeHtml(contract.version || '')} ${escapeHtml(contract.title || '')}</span>`
        : `<span style="color:#a53b22;"><i class="fas fa-exclamation-circle"></i> 활성 픽스데이 계약서가 없어요. 계약서 관리에서 '픽스데이' 타입으로 먼저 등록해 주세요.</span>`;
    return `
        ${_fixdayCardHead(false, '방학 시작일과 수강료를 미리 픽스하는 날 (1년에 한 번)')}
        <div style="display:flex; align-items:center; gap:10px; margin-top:18px;">
            <label for="fixdaySeats" style="font-size:13px; color:#475569; width:84px;">자리 수</label>
            <input id="fixdaySeats" type="number" min="1" max="100" value="10" oninput="_fixdaySyncStartButton()"
                   style="width:72px; padding:9px 10px; border:none; border-radius:8px; background:#eef1f5; font-size:14px; font-weight:600; text-align:center; font-family:inherit;">
            <span style="font-size:11.5px; color:#94a3b8;">입금 확인 기준으로 세요</span>
        </div>
        <div style="display:flex; align-items:flex-start; gap:10px; margin-top:10px;">
            <label for="fixdayInfoUrl" style="font-size:13px; color:#475569; width:84px; padding-top:9px;">안내 글 주소</label>
            <div style="flex:1;">
                <input id="fixdayInfoUrl" type="url" placeholder="https://blog.naver.com/…" oninput="_fixdaySyncStartButton()"
                       style="width:100%; box-sizing:border-box; padding:9px 10px; border:none; border-radius:8px; background:#eef1f5; font-size:13px; font-family:inherit;">
                <div style="font-size:11.5px; color:#94a3b8; margin-top:4px;">이번 픽스데이 블로그 글 주소(기록용). 글을 게시한 뒤 넣어 주세요. 메인 한 줄은 공홈 안 픽스데이 안내(fixday.html)로 가요.</div>
            </div>
        </div>
        <div style="font-size:12px; margin-top:12px;">${contractLine}</div>
        <div style="background:#f6f3fa; border-radius:12px; padding:12px 14px; margin-top:14px; font-size:12px; color:#475569; line-height:1.8;">
            <div style="font-weight:700; color:#4c1d95; margin-bottom:2px;">시작하면 이렇게 바뀌어요</div>
            · 메인 첫 화면에 픽스데이 한 줄이 보여요<br>
            · 개별분석을 기다리는 학생 화면에 픽스데이 기간 안내가 보여요<br>
            · 승인받은 학생 화면에 자리 카드(N/<span class="fixdaySeatsEcho">10</span>)가 보여요<br>
            · 새 개별분석의 픽스데이 스위치와 스라첨삭이 켜진 채로 열려요<br>
            · 신청서 관리 맨 위에 진행 줄이 생겨요
            <div style="color:#94a3b8; margin-top:4px;"><span class="fixdaySeatsEcho">10</span>자리가 차거나 [종료하기]를 누르면 문구 없이 모두 사라져요.</div>
        </div>
        <div id="fixdayStartWhy" style="font-size:11.5px; color:#a53b22; text-align:right; margin-top:12px; min-height:16px;"></div>
        <div style="display:flex; justify-content:flex-end; margin-top:4px;">
            <button id="fixdayStartBtn" type="button" onclick="startFixday()" style="padding:10px 18px; border:none; border-radius:9px; background:#7c68a8; color:#fff; font-size:13.5px; font-weight:700; cursor:pointer; font-family:inherit;">픽스데이 시작</button>
        </div>`;
}

// [픽스데이 시작]을 누를 수 있는지: 활성 픽스데이 계약서 + https 주소 + 자리 수 1~100. 못 누르면 이유 한 줄.
let _fixdayContractOk = false;
function _fixdaySyncStartButton(contract) {
    if (contract !== undefined) _fixdayContractOk = !!contract;
    const btn = document.getElementById('fixdayStartBtn');
    if (!btn) return;
    const seats = parseInt(document.getElementById('fixdaySeats')?.value, 10);
    const url = (document.getElementById('fixdayInfoUrl')?.value || '').trim();
    document.querySelectorAll('.fixdaySeatsEcho').forEach(el => { el.textContent = (seats >= 1 && seats <= 100) ? seats : '?'; });
    const why = !_fixdayContractOk ? '픽스데이 계약서가 먼저 있어야 해요'
        : !(seats >= 1 && seats <= 100) ? '자리 수는 1에서 100 사이로 넣어 주세요'
        : !FIXDAY_URL_RE.test(url) ? '안내 글 주소(https://…)를 넣어 주세요'
        : '';
    btn.disabled = !!why;
    btn.style.opacity = why ? '0.45' : '1';
    btn.style.cursor = why ? 'not-allowed' : 'pointer';
    const whyEl = document.getElementById('fixdayStartWhy');
    if (whyEl) whyEl.textContent = why;
}

async function startFixday() {
    const seats = parseInt(document.getElementById('fixdaySeats')?.value, 10);
    const url = (document.getElementById('fixdayInfoUrl')?.value || '').trim();
    if (!confirm(`픽스데이를 시작할까요?\n\n자리 ${seats}개 · 안내 글: ${url}\n\n메인 첫 화면과 학생 화면에 바로 보여요.`)) return;
    const btn = document.getElementById('fixdayStartBtn');
    if (btn) btn.disabled = true;
    try {
        const u = JSON.parse(localStorage.getItem('iontoefl_user') || 'null');
        await supabaseAPI.rpc('fixday_start', { p_seats: seats, p_info_url: url, p_by: (u && (u.email || u.name)) || null });
    } catch (e) {
        alert('❌ 시작하지 못했어요.\n\n' + (e.message || ''));
    }
    await loadFixdayTab();
}

function _fixdayRunningHtml(cur) {
    return `
        ${_fixdayCardHead(true, `${fixdayDateLabel(cur.started_at)} 시작 · ${cur.seats}자리가 차면 자동으로 조용히 종료돼요`)}
        <div style="display:flex; justify-content:space-between; align-items:center; gap:14px; flex-wrap:wrap; background:#f6f3fa; border-radius:12px; padding:14px 16px; margin-top:16px;">
            <div>
                <div style="font-size:11.5px; color:#7c6a99;">등록 (입금 확인 기준)</div>
                <div style="font-size:22px; font-weight:700; color:#4c1d95; font-variant-numeric:tabular-nums;">${cur.filled} / ${cur.seats}</div>
                <div style="font-size:11.5px; color:#94a3b8;">입금 대기 ${cur.pending}명</div>
            </div>
            ${fixdayDotsHtml(cur.filled, cur.seats, 9)}
        </div>
        <div style="font-size:12px; color:#64748b; margin-top:10px; word-break:break-all;">안내 글: <a href="${escapeHtml(cur.info_url)}" target="_blank" rel="noopener" style="color:#7c68a8;">${escapeHtml(cur.info_url)}</a></div>
        <div style="display:flex; justify-content:flex-end; margin-top:14px;">
            <button type="button" onclick="closeFixdayFromSettings(${Number(cur.id)})" style="padding:9px 16px; border:none; border-radius:9px; background:#f5eeee; color:#a53b22; font-size:13px; font-weight:700; cursor:pointer; font-family:inherit;">픽스데이 종료하기</button>
        </div>`;
}

function closeFixdayFromSettings(roundId) {
    fixdayConfirmClose(async () => {
        await fixdayCloseRound(roundId);
        await loadFixdayTab();
    });
}

// 지난 픽스데이: 열려 있는 회차를 뺀 모든 회차. 끝난 날 = 정원 마감 시각 또는 대표가 종료한 시각 중 먼저.
function _fixdayHistoryHtml(st) {
    const openId = fixdayOpenRoundId(st);
    const past = (st.rounds || []).filter(r => r.id !== openId);
    const total = (st.rounds || []).length;
    const rows = past.map(r => {
        const n = total - (st.rounds || []).findIndex(x => x.id === r.id);
        const fullMs = r.full_at ? new Date(r.full_at).getTime() : NaN;
        const closedMs = r.closed_at ? new Date(r.closed_at).getTime() : NaN;
        const byFull = !isNaN(fullMs) && (isNaN(closedMs) || fullMs <= closedMs);
        const endAt = byFull ? r.full_at : r.closed_at;
        return `
            <div style="display:flex; justify-content:space-between; gap:10px; padding:9px 0; font-size:12.5px; color:#475569; border-top:1px solid #f1f5f9;">
                <span>${n}회 · ${fixdayDateLabel(r.started_at)} 시작 · ${endAt ? fixdayDateLabel(endAt) + ' 종료' : '-'} <span style="color:#94a3b8;">(${byFull ? '정원 마감' : '대표 종료'})</span></span>
                <span style="font-weight:600; color:#4c1d95; white-space:nowrap;">등록 ${r.filled}/${r.seats}</span>
            </div>`;
    }).join('');
    return `
        <div style="margin-top:22px;">
            <div style="font-size:13px; font-weight:700; color:#1e293b; margin-bottom:6px;">지난 픽스데이</div>
            ${rows || '<div style="font-size:12px; color:#94a3b8;">아직 기록이 없어요. 끝나면 시작일·끝난 날·등록 인원이 여기에 남아요.</div>'}
        </div>`;
}
