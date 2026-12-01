-- [픽스데이 가격 분기 2026-12-01] 운영 정의(2026-12-01 읽기 전용 사본) + fixday_round_id 한 줄.
-- 운영 적용은 20261201_fixday_rounds.sql 다음, 화면 배포 전에. 대표 별도 승인 뒤에만.
CREATE OR REPLACE FUNCTION public.process_scheduled_analysis_releases()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
    v_service_key text;
    v_edge_url text := 'https://qpqjevecjejvbeuogtbx.supabase.co/functions/v1/kakaotalk-notify';
    rec record;
    v_alim_type text;
    v_now_ms bigint;
    v_payload jsonb;
    v_is_incentive boolean;
    v_is_update boolean;
    v_correction_enabled boolean;
    v_correction_start_date date;
    v_correction_end_date date;
    v_user_id uuid;
BEGIN
    -- Vault에서 service_role_key 조회
    SELECT decrypted_secret INTO v_service_key
    FROM vault.decrypted_secrets
    WHERE name = 'supabase_service_role_key'
    LIMIT 1;

    IF v_service_key IS NULL THEN
        RAISE WARNING 'service_role_key not found in vault';
        RETURN;
    END IF;

    -- 현재 시각을 밀리초로 (analysis_first_saved_at과 같은 단위)
    v_now_ms := (extract(epoch from now()) * 1000)::bigint;

    -- 예약 시각이 도래한 신청서 조회
    FOR rec IN
        SELECT a.*
        FROM applications a
        WHERE a.analysis_alimtalk_scheduled_at IS NOT NULL
          AND a.analysis_alimtalk_scheduled_at <= now()
          AND a.analysis_status_pending IS NOT NULL
          AND a.analysis_content_pending IS NOT NULL
        FOR UPDATE OF a SKIP LOCKED
    LOOP
        v_payload := COALESCE(rec.analysis_pending_payload, '{}'::jsonb);
        -- [2026-11-26] 예약 정보에 학생 유형 키가 빠져도 원 행 값을 쓴다(빠졌다고 수강 희망 알림톡 50236이 나가지 않게).
        v_is_incentive := COALESCE((v_payload->>'is_incentive_applicant')::boolean, rec.is_incentive_applicant, false);
        v_is_update := COALESCE((v_payload->>'is_analysis_update')::boolean, false);

        -- 임시 보관 데이터를 정식 컬럼으로 이전 + 공개 트리거 컬럼 세팅
        -- payload는 폼에서 완전히 새로 만든 값이므로 키가 있으면 무조건 적용
        -- (NULL 의도를 보존하기 위해 COALESCE 미사용)
        UPDATE applications
        SET
            -- 공개 트리거 컬럼들
            analysis_status   = rec.analysis_status_pending,
            analysis_content  = rec.analysis_content_pending,
            analysis_saved_at = v_now_ms,
            -- analysis_first_saved_at: 동의 데드라인 타이머의 기준 시각.
            -- '승인'으로 발송될 때만 시작한다. 조건부승인/거부는 아직 협의/종료 단계이므로
            -- 타이머를 시작하지 않는다(NULL 유지). 이후 관리자가 '승인'으로 전환 저장하는
            -- 시점(admin-manage-modal)에서 새로 기록된다.
            -- (이미 값이 있으면 그대로 유지: 예약 → 발송 후 다시 수정 케이스 방지)
            analysis_first_saved_at = CASE
                WHEN rec.analysis_status_pending = '승인'
                    THEN COALESCE(applications.analysis_first_saved_at, v_now_ms)
                ELSE applications.analysis_first_saved_at
            END,

            -- 부가 필드들 (payload에서 복원). 키가 존재하지 않으면 기존 값 유지.
            assigned_program       = CASE WHEN v_payload ? 'assigned_program'       THEN v_payload->>'assigned_program'                       ELSE applications.assigned_program END,
            schedule_start         = CASE WHEN v_payload ? 'schedule_start'         THEN v_payload->>'schedule_start'                         ELSE applications.schedule_start END,
            schedule_end           = CASE WHEN v_payload ? 'schedule_end'           THEN v_payload->>'schedule_end'                           ELSE applications.schedule_end END,
            program_price          = CASE WHEN v_payload ? 'program_price'          THEN (v_payload->>'program_price')::bigint                ELSE applications.program_price END,
            discount_amount        = CASE WHEN v_payload ? 'discount_amount'        THEN (v_payload->>'discount_amount')::bigint              ELSE applications.discount_amount END,
            additional_discount    = CASE WHEN v_payload ? 'additional_discount'    THEN (v_payload->>'additional_discount')::bigint          ELSE applications.additional_discount END,
            discount_reason        = CASE WHEN v_payload ? 'discount_reason'        THEN v_payload->>'discount_reason'                        ELSE applications.discount_reason END,
            final_price            = CASE WHEN v_payload ? 'final_price'            THEN (v_payload->>'final_price')::bigint                  ELSE applications.final_price END,
            correction_enabled     = CASE WHEN v_payload ? 'correction_enabled'     THEN (v_payload->>'correction_enabled')::boolean          ELSE applications.correction_enabled END,
            correction_start_date  = CASE WHEN v_payload ? 'correction_start_date'  THEN v_payload->>'correction_start_date'                  ELSE applications.correction_start_date END,
            correction_end_date    = CASE WHEN v_payload ? 'correction_end_date'    THEN NULLIF(v_payload->>'correction_end_date','')::date   ELSE applications.correction_end_date END,
            correction_fee         = CASE WHEN v_payload ? 'correction_fee'         THEN (v_payload->>'correction_fee')::bigint               ELSE applications.correction_fee END,
            is_incentive_applicant = CASE WHEN v_payload ? 'is_incentive_applicant' THEN (v_payload->>'is_incentive_applicant')::boolean      ELSE applications.is_incentive_applicant END,
            -- [M10 수리 2026-09-15] 예약 payload 의 과정 구분/내챌 자기주도/완료 종료일 세 항목도 같은 규칙으로 복사한다.
            --   키가 있으면 명시적 false/null 포함 그대로 적용, 키가 없으면 기존 정식값 유지. 일반/프로모션 동일. (다른 열·UPSERT·알림 무변경)
            course_track           = CASE WHEN v_payload ? 'course_track'           THEN v_payload->>'course_track'                           ELSE applications.course_track END,
            self_paced             = CASE WHEN v_payload ? 'self_paced'             THEN (v_payload->>'self_paced')::boolean                  ELSE applications.self_paced END,
            self_paced_end_date    = CASE WHEN v_payload ? 'self_paced_end_date'    THEN NULLIF(v_payload->>'self_paced_end_date','')::date  ELSE applications.self_paced_end_date END,
            -- [개별분석 프로모션 분기 2026-11-26] 동의 기간·추천 이유도 같은 규칙으로 복사(키가 있으면 적용, 없으면 기존 값).
            analysis_agree_window_hours = CASE WHEN v_payload ? 'analysis_agree_window_hours' THEN NULLIF(v_payload->>'analysis_agree_window_hours','')::smallint ELSE applications.analysis_agree_window_hours END,
            analysis_recommend_reason   = CASE WHEN v_payload ? 'analysis_recommend_reason'   THEN v_payload->>'analysis_recommend_reason'                     ELSE applications.analysis_recommend_reason END,
            -- [픽스데이 가격 분기 2026-12-01] 어느 회차의 픽스데이 가격인지도 같은 규칙으로 복사(키가 있으면 null 포함 적용, 없으면 기존 값).
            fixday_round_id             = CASE WHEN v_payload ? 'fixday_round_id'             THEN NULLIF(v_payload->>'fixday_round_id','')::bigint            ELSE applications.fixday_round_id END,
            -- 처음 승인 공개(아직 기준 시각 없음): 즉시발송과 같게 다시 열기·두 마감 알림 기록을 비우고, 무료 분석이면 입문서를 켠다(끄지는 않음).
            analysis_deadline_override      = CASE WHEN rec.analysis_status_pending = '승인' AND applications.analysis_first_saved_at IS NULL THEN NULL ELSE applications.analysis_deadline_override END,
            analysis_agree_reminder_sent_at = CASE WHEN rec.analysis_status_pending = '승인' AND applications.analysis_first_saved_at IS NULL THEN NULL ELSE applications.analysis_agree_reminder_sent_at END,
            incentive_warning_sent_at       = CASE WHEN rec.analysis_status_pending = '승인' AND applications.analysis_first_saved_at IS NULL THEN NULL ELSE applications.incentive_warning_sent_at END,
            book_access_enabled             = CASE WHEN rec.analysis_status_pending = '승인' AND applications.analysis_first_saved_at IS NULL AND v_is_incentive THEN true ELSE applications.book_access_enabled END,

            -- 단계 진행
            current_step = GREATEST(COALESCE(applications.current_step, 0), 2),
            status = '개별분석완료',

            -- 예약 데이터 정리 (재발송 방지)
            analysis_alimtalk_scheduled_at = NULL,
            analysis_status_pending = NULL,
            analysis_content_pending = NULL,
            analysis_pending_payload = NULL
        WHERE applications.id = rec.id;

        -- 첨삭 포함 시 correction_schedules UPSERT (즉시 발송 흐름과 동등하게 처리)
        v_correction_enabled := COALESCE((v_payload->>'correction_enabled')::boolean, false);
        v_correction_start_date := NULLIF(v_payload->>'correction_start_date', '')::date;
        v_correction_end_date := NULLIF(v_payload->>'correction_end_date', '')::date;
        v_user_id := rec.user_id;
        IF v_correction_enabled AND v_correction_start_date IS NOT NULL AND v_user_id IS NOT NULL THEN
            INSERT INTO correction_schedules (user_id, start_date, duration_weeks, end_date)
            VALUES (v_user_id, v_correction_start_date, 4, v_correction_end_date)
            ON CONFLICT (user_id) DO UPDATE
                SET start_date = EXCLUDED.start_date,
                    duration_weeks = EXCLUDED.duration_weeks,
                    end_date = EXCLUDED.end_date;
        END IF;

        -- 알림톡 유형 결정: 수정이면 analysis_updated, 조건부승인/거부면 analysis_registered(50226), 그 외 기존 분기
        v_alim_type := CASE
            WHEN v_is_update THEN 'analysis_updated'
            WHEN rec.analysis_status_pending IN ('조건부승인', '거부') THEN 'analysis_registered'
            WHEN v_is_incentive THEN 'incentive_analysis_complete'
            ELSE 'analysis_complete'
        END;

        -- 알림톡 발송 (전화번호가 있는 경우만)
        IF rec.phone IS NOT NULL AND rec.phone <> '' THEN
            PERFORM net.http_post(
                url := v_edge_url,
                body := jsonb_build_object(
                    'type', v_alim_type,
                    'data', jsonb_build_object(
                        'name', COALESCE(rec.name, ''),
                        'phone', rec.phone,
                        'app_id', rec.id
                    )
                ),
                headers := jsonb_build_object(
                    'Content-Type', 'application/json',
                    'Authorization', 'Bearer ' || v_service_key
                )
            );
        END IF;
    END LOOP;
END;
$function$;
