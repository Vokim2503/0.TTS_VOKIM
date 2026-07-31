/**
 * NarrationStudio — 프론트엔드 로직 (app.js)
 * edge-tts 기반 백엔드와 통신합니다.
 *
 * [상태 바 구조]
 * setJobStatus('idle')    → 대기 중 (회색, 빈 바)
 * setJobStatus('loading') → 변환 중 (보라, shimmer 애니메이션)
 * setJobStatus('playing') → 재생 중 (청록, 실시간 진행률)
 * setJobStatus('paused')  → 일시정지 (노랑, 정적 진행률)
 * setJobStatus('done')    → 완료 (초록, 100% 바)
 */

const API_BASE = "http://127.0.0.1:7788";

// ─────────────────────────────────────────────
// 앱 전역 상태 관리
// ─────────────────────────────────────────────
const state = {
  voices:          [],
  selectedVoice:   "M1",
  selectedStyle:   "default",   // 나레이션 스타일 전역 상태값 (기본: default)
  isPlaying:       false,        // 현재 오디오가 실제로 재생되고 있는지 여부
  isPaused:        false,        // 재생이 일시정지(정지) 상태인지 여부
  isWorking:       false,        // 현재 음성 변환 루프가 전체적으로 실행 중인지 표시하는 플래그
  chunks:          [],           // 문장 단위로 분할된 텍스트 및 오디오 객체 큐 [{ text, punc, blob, url }]
  currentIndex:    0,            // 현재 변환/재생 중인 문장의 인덱스 번호
  abortController: null,         // 진행 중인 변환 요청(fetch)을 중간에 끊기 위한 제어기
  isServerShutdown: false,       // 서버 종료 여부를 추적하여 헬스체크 팝업 오류를 방지하는 플래그
  playSessionId:   0,            // 신규: 이전 비동기 잔여물 덮어쓰기 방지용 재생 세션 ID
  rawText:         "",           // 신규: 현재 생성 및 재생 중인 원본 대본 텍스트 (대본이 변경되었는지 감지하기 위해 사용)
  
  // ── 메뉴 설정 백업용 전역 상태 (대사는 변경되지 않아도 설정이 변경되면 캐시를 파기하기 위해 사용) ──
  rawVoice:        "",
  rawStyle:        "",
  rawRate:         "",
  rawPitch:        "",
  rawReverb:       "",
  rawSilenceBase:  "",           // 신규: 백업용 기본 무음 시간
  rawSilencePunc:  "",           // 신규: 백업용 구두점 가산 시간
  
  // ── 선합성(녹음 작업) 진행 중 여부 플래그 ──
  isSynthesizing:  false,
};

const $ = (id) => document.getElementById(id);

// ─────────────────────────────────────────────
// DOM 요소 참조 정의
// ─────────────────────────────────────────────
const el = {
  textInput:          $("textInput"),
  charCount:          $("charCount"),
  btnClear:           $("btnClear"),
  btnLoadFile:        $("btnLoadFile"),
  fileInput:          $("fileInput"),

  voiceSelect:        $("voiceSelect"),
  voiceDescBox:       $("voiceDescBox"),

  styleSelect:        $("styleSelect"),      // 나레이션 스타일 드롭다운
  styleDescBox:       $("styleDescBox"),     // 나레이션 스타일 설명 박스

  rateSlider:         $("rateSlider"),
  pitchSlider:        $("pitchSlider"),
  reverbSlider:       $("reverbSlider"),     // 신규 음성 울림 슬라이더
  silenceBaseSlider:  $("silenceBaseSlider"), // 신규 기본 무음 시간 슬라이더
  silencePuncSlider:  $("silencePuncSlider"), // 신규 구두점 추가 시간 슬라이더
  volSlider:          $("volSlider"),
  chunkSlider:        $("chunkSlider"),

  rateDisplay:        $("rateDisplay"),
  pitchDisplay:       $("pitchDisplay"),
  reverbDisplay:      $("reverbDisplay"),    // 신규 음성 울림 뱃지
  silenceBaseDisplay: $("silenceBaseDisplay"),// 신규 기본 무음 시간 뱃지
  silencePuncDisplay: $("silencePuncDisplay"),// 신규 구두점 추가 시간 뱃지
  volDisplay:         $("volDisplay"),
  chunkDisplay:       $("chunkDisplay"),

  btnResetSettings:   $("btnResetSettings"),

  audioPlayer:        $("audioPlayer"),
  
  // ── 4버튼 제어부 바인딩 ──
  btnStart:           $("btnStart"),         // 시작 (재개)
  btnStop:            $("btnStop"),          // 중지 (완전 중단 및 음성 잔여분 삭제)
  btnPause:           $("btnPause"),         // 정지 (잠시 멈춤 - 일시정지)

  // ── 🎙️ 녹음 작업 진행 바 바인딩 ──
  recordProgress:        $("recordProgress"),
  recordProgressPercent:  $("recordProgressPercent"),
  recordProgressFill:     $("recordProgressFill"),

  // ── 통합 작업 상태 바 요소들 ──
  jobStatus:          $("jobStatus"),        // 상태 바 컨테이너 (className 변경으로 스타일 전환)
  jobDot:             $("jobDot"),           // 상태 표시 도트
  jobLabel:           $("jobLabel"),         // 상태 텍스트 (대기 중 / 변환 중 / 재생 중 ...)
  jobTime:            $("jobTime"),          // 재생 시간 표시 (0:00 / 2:34)
  jobBarFill:         $("jobBarFill"),       // 진행 바 채우기
  jobText:            $("jobText"),          // 현재 텍스트 미리보기

  btnDownloadCurrent: $("btnDownloadCurrent"), // WAV 다운로드 버튼
  downloadStatus:     $("downloadStatus"),
  downloadStatusText: $("downloadStatusText"),

  serverStatus:       $("serverStatus"),
  btnShutdown:        $("btnShutdown"),      // 서버 종료 버튼
  btnRestart:         $("btnRestart"),       // 작업 재시작 버튼
  toastContainer:     $("toastContainer"),
};

// ═══════════════════════════════════════════════════
//  초기화 프로세스
// ═══════════════════════════════════════════════════
async function init() {
  // HTML 상에 정의된 모든 data-icon 요소들을 SVG 아이콘으로 자동 치환합니다.
  if (window.Icons) {
    window.Icons.replace();
  }

  // 💡 [최우선 규칙 적용]: 사용자가 강제 새로고침(Cmd+Shift+R)을 수행했을 때 브라우저 폼 복원을 방지하고,
  // 무조건 텍스트 입력창과 글자 수 카운터를 깨끗한 빈 상태로 초기화합니다.
  if (el.textInput) {
    el.textInput.value = "";
  }
  if (el.charCount) {
    el.charCount.textContent = "0";
  }

  await checkServerStatus();
  await loadVoices();
  registerEvents();
  updateAllSliders();
  updateControlButtons(); // 초기 버튼 활성화 상태 적용
  console.log("✅ NarrationStudio 준비 완료!");
}

// ═══════════════════════════════════════════════════
//  서버 헬스체크 (상태 모니터링)
// ═══════════════════════════════════════════════════
async function checkServerStatus() {
  // 사용자가 서버 종료 버튼을 눌렀다면 헬스체크 호출과 타이머 예약을 영구 중단합니다.
  if (state.isServerShutdown) return;

  const statusEl = el.serverStatus;
  const textEl   = statusEl.querySelector(".status-text");

  try {
    const res  = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
    const data = await res.json();
    if (res.ok && data.engine_ready) {
      statusEl.className = "server-status online";
      textEl.textContent = "서버 연결됨 ✅";
    } else {
      statusEl.className = "server-status offline";
      textEl.textContent = "엔진 오류 ⚠️";
      showToast("TTS 엔진을 로드하지 못했습니다.", "error");
    }
  } catch {
    // 예외 발생 시점에도 서버 종료 상태인지 다시 한번 검사하여 팝업을 철저히 차단합니다.
    if (state.isServerShutdown) return;

    statusEl.className = "server-status offline";
    textEl.textContent = "서버 오프라인";
    showToast("⚠️ 서버에 연결할 수 없습니다. start.command를 실행하세요.", "error");
  }

  // 아직 종료되지 않은 경우에만 12초 뒤 다음 체크를 예약합니다.
  if (!state.isServerShutdown) {
    setTimeout(checkServerStatus, 12000);
  }
}

// ═══════════════════════════════════════════════════
//  목소리 데이터 목록 처리
// ═══════════════════════════════════════════════════
async function loadVoices() {
  try {
    const res  = await fetch(`${API_BASE}/api/voices`);
    const data = await res.json();
    state.voices = data.voices;
    renderVoiceDropdown();
  } catch {
    el.voiceSelect.innerHTML = `<option value="">⚠️ 목소리 목록 불러오기 실패</option>`;
  }
}

function renderVoiceDropdown() {
  const males   = state.voices.filter(v => v.gender === "male");
  const females = state.voices.filter(v => v.gender === "female");
  el.voiceSelect.innerHTML = [
    `<optgroup label="🎙️ 남성">` + males.map(v =>
      `<option value="${v.id}" ${v.id === state.selectedVoice ? "selected" : ""}>${v.label || v.name}</option>`
    ).join("") + `</optgroup>`,
    `<optgroup label="🎤 여성">` + females.map(v =>
      `<option value="${v.id}" ${v.id === state.selectedVoice ? "selected" : ""}>${v.label || v.name}</option>`
    ).join("") + `</optgroup>`,
  ].join("");
  updateVoiceDesc(state.selectedVoice);
}

function selectVoice(id) {
  state.selectedVoice = id;
  updateVoiceDesc(id);
  const v = state.voices.find(x => x.id === id);
  if (v) showToast(`🎤 "${v.label || v.name}" 선택됨`, "info");
}

function updateVoiceDesc(id) {
  const v = state.voices.find(x => x.id === id);
  if (v && el.voiceDescBox) {
    const genderTag = v.gender === "male" ? "남성" : "여성";
    const langTag   = v.lang === "ko" ? "한국어" : "영어";
    el.voiceDescBox.innerHTML =
      `<span class="desc-tag ${v.gender}">${genderTag} · ${langTag}</span> ${v.description}`;
  }
}

// ═══════════════════════════════════════════════════
//  슬라이더 값 및 배경색 업데이트
// ═══════════════════════════════════════════════════
function updateRateDisplay() {
  const v    = parseInt(el.rateSlider.value);
  const mult = (1.0 + v / 100).toFixed(2);
  el.rateDisplay.textContent = `${mult}×`;
  const pct = ((v - (-50)) / 150) * 100;
  el.rateSlider.style.setProperty("--val", `${pct}%`);
}

function updatePitchDisplay() {
  const v = parseInt(el.pitchSlider.value);
  el.pitchDisplay.textContent = v === 0 ? "±0%" : v > 0 ? `+${v}%` : `${v}%`;
  const pct = ((v - (-20)) / 40) * 100;
  el.pitchSlider.style.setProperty("--val", `${pct}%`);
}

function updateVolDisplay() {
  const v = parseInt(el.volSlider.value);
  el.volDisplay.textContent = v === 0 ? "+0%" : v > 0 ? `+${v}%` : `${v}%`;
  const pct = ((v - (-50)) / 100) * 100;
  el.volSlider.style.setProperty("--val", `${pct}%`);
}

function updateReverbDisplay() {
  const v = parseInt(el.reverbSlider.value);
  el.reverbDisplay.textContent = `${v}%`;
  const pct = v; 
  el.reverbSlider.style.setProperty("--val", `${pct}%`);
}

// 신규: 기본 무음 시간 뱃지 및 배경 갱신
function updateSilenceBaseDisplay() {
  const v = parseFloat(el.silenceBaseSlider.value);
  el.silenceBaseDisplay.textContent = `${v.toFixed(2)}초`;
  const pct = (v / 2.0) * 100; // 0.0 ~ 2.0 초 기준
  el.silenceBaseSlider.style.setProperty("--val", `${pct}%`);
}

// 신규: 구두점 추가 시간 뱃지 및 배경 갱신
function updateSilencePuncDisplay() {
  const v = parseFloat(el.silencePuncSlider.value);
  el.silencePuncDisplay.textContent = `${v.toFixed(2)}초`;
  const pct = (v / 0.5) * 100; // 0.0 ~ 0.5 초 기준
  el.silencePuncSlider.style.setProperty("--val", `${pct}%`);
}

function updateChunkDisplay() {
  const v = parseInt(el.chunkSlider.value);
  el.chunkDisplay.textContent = `${v.toLocaleString()}자`;
  const pct = ((v - 1000) / 4000) * 100;
  el.chunkSlider.style.setProperty("--val", `${pct}%`);
}

function updateAllSliders() {
  updateRateDisplay();
  updatePitchDisplay();
  updateReverbDisplay(); 
  updateSilenceBaseDisplay(); // 신규 추가
  updateSilencePuncDisplay(); // 신규 추가
  updateVolDisplay();
  updateChunkDisplay();
}

// ═══════════════════════════════════════════════════
//  이벤트 리스너 등록
// ═══════════════════════════════════════════════════
function registerEvents() {

  el.textInput.addEventListener("input", () => {
    el.charCount.textContent = el.textInput.value.length.toLocaleString();
  });

  el.btnClear.addEventListener("click", () => {
    el.textInput.value       = "";
    el.charCount.textContent = "0";
    showToast("🗑️ 텍스트 입력창이 비워졌습니다.", "info");
  });

  el.btnLoadFile.addEventListener("click", () => el.fileInput.click());
  el.fileInput.addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      el.textInput.value = ev.target.result;
      el.textInput.dispatchEvent(new Event("input"));
      showToast(`📂 "${file.name}" 불러오기 완료`, "success");
    };
    reader.readAsText(file, "UTF-8");
    e.target.value = "";
  });

  el.voiceSelect.addEventListener("change", () => selectVoice(el.voiceSelect.value));
  el.styleSelect.addEventListener("change", () => selectStyle(el.styleSelect.value)); 

  el.rateSlider.addEventListener("input",  updateRateDisplay);
  el.pitchSlider.addEventListener("input", updatePitchDisplay);
  el.reverbSlider.addEventListener("input", updateReverbDisplay); 
  el.silenceBaseSlider.addEventListener("input", updateSilenceBaseDisplay); // 신규
  el.silencePuncSlider.addEventListener("input", updateSilencePuncDisplay); // 신규
  el.volSlider.addEventListener("input",   updateVolDisplay);
  el.chunkSlider.addEventListener("input", updateChunkDisplay);

  el.btnResetSettings.addEventListener("click", () => {
    el.rateSlider.value  = "0";
    el.pitchSlider.value = "0";
    el.reverbSlider.value = "0";   
    el.silenceBaseSlider.value = "0.10"; // 신규 리셋값 (기본 무음 0.10초)
    el.silencePuncSlider.value = "0.05"; // 신규 리셋값
    el.volSlider.value   = "0";
    el.chunkSlider.value = "5000";
    updateAllSliders();
    showToast("🔄 설정이 초기화되었습니다.", "info");
  });

   // 4버튼 제어부 클릭 이벤트 핸들러 바인딩 (중지 버튼은 알림 출력 여부 설정)
   el.btnStart.addEventListener("click",       togglePlay);       // 시작 (재개)
   el.btnStop.addEventListener("click",        () => stopPlayback(false)); // 중지 (완전 중단 및 음성 잔여분 삭제, 토스트 노출)
   el.btnPause.addEventListener("click",       pausePlayback);    // 정지 (잠시 멈춤 - 일시정지)

  // 개별 오디오 재생 완료 시의 이벤트 리스너 연동
  el.audioPlayer.addEventListener("ended",      onAudioEnded);
  el.audioPlayer.addEventListener("timeupdate", onTimeUpdate);
  el.audioPlayer.addEventListener("error", () => {
    showToast("❌ 오디오 재생 오류가 발생했습니다.", "error");
    stopPlayback();
  });

  el.btnDownloadCurrent.addEventListener("click", downloadCurrent);
  el.btnShutdown.addEventListener("click",        shutdownServer); 
  el.btnRestart.addEventListener("click",         resetAllWork);   
  
  document.querySelectorAll(".btn-tag").forEach(btn => {
    btn.addEventListener("click", () => {
      const tag = btn.getAttribute("data-tag");
      insertTagAtCursor(el.textInput, tag);
    });
  });
}

/** 텍스트 입력창 내 커서 위치에 감정 태그 삽입 */
function insertTagAtCursor(textarea, tag) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const text = textarea.value;
  
  const before = text.substring(0, start);
  const after = text.substring(end);
  const insertText = ` ${tag} `; 
  
  textarea.value = before + insertText + after;
  el.charCount.textContent = textarea.value.length.toLocaleString();
  
  const newCursorPos = start + insertText.length;
  textarea.focus();
  textarea.setSelectionRange(newCursorPos, newCursorPos);
  
  showToast(`✨ 감정 태그 ${tag} 삽입 완료!`, "success");
}

// ─────────────────────────────────────────────
//  통합 작업 상태 바 제어
//  상태: 'idle' | 'loading' | 'playing' | 'paused' | 'done'
// ─────────────────────────────────────────────

/**
 * 상태 바의 상태를 변경합니다.
 *
 * @param {'idle'|'loading'|'playing'|'paused'|'done'} status - 표시할 상태
 * @param {Object} opts - 추가 옵션
 * @param {string} [opts.text]  - jobText 미리보기 텍스트
 * @param {number} [opts.pct]   - 진행률 (0~100)
 * @param {string} [opts.time]  - 시간 표시 문자열 (예: "1:23 / 2:45")
 */
function setJobStatus(status, opts = {}) {
  el.jobStatus.className = `job-status job-status--${status}`;

  const labels = {
    idle:    "대기 중",
    loading: "🎙️ 음성 변환 중...",
    playing: "▶ 재생 중",
    paused:  "⏸ 일시정지",
    done:    "✅ 완료",
  };
  el.jobLabel.textContent = labels[status] || status;

  if (status === "loading") {
    // 음성 변환 로딩 중일 때는 전달받은 진행률(opts.pct)로 프로그레스 바를 정밀하게 채웁니다.
    const pct = opts.pct !== undefined ? opts.pct : 0;
    el.jobBarFill.style.width = `${pct}%`;
    el.jobBarFill.style.transition = "width 0.3s ease";
  } else if (status === "done") {
    el.jobBarFill.style.width = "100%";
    el.jobBarFill.style.transition = "width 0.5s ease";
  } else if (status === "idle") {
    el.jobBarFill.style.width = "0%";
    el.jobBarFill.style.transition = "width 0.4s ease";
  } else if (opts.pct !== undefined) {
    el.jobBarFill.style.width = `${opts.pct}%`;
    el.jobBarFill.style.transition = "width 0.3s ease";
  }

  el.jobTime.textContent = opts.time || "";
  if (opts.text !== undefined) el.jobText.textContent = opts.text;
}

// ═══════════════════════════════════════════════════
//  문장 분할 자바스크립트 헬퍼 함수
// ═══════════════════════════════════════════════════
function splitTextIntoSentences(text) {
  if (!text.trim()) return [];
  
  // 마침표, 쉼표, 느낌표, 물음표 등 문장 구분 기호를 기준으로 텍스트를 문장 단위로 분할합니다.
  // 이 정규식은 백엔드의 split_text_with_punctuation과 정확히 일치하여 작동합니다.
  const pattern = /([.,!?。！？，、…]+\s*)/;
  const parts = text.split(pattern);
  
  const chunks = [];
  let i = 0;
  while (i < parts.length) {
    const chunkText = parts[i].trim();
    let punc = "";
    if (i + 1 < parts.length) {
      punc = parts[i + 1];
    }
    
    if (chunkText) {
      chunks.push({ text: chunkText, punc: punc, blob: null, url: null });
    } else if (punc && chunks.length > 0) {
      chunks[chunks.length - 1].punc += punc;
    }
    i += 2;
  }
  return chunks;
}

// ═══════════════════════════════════════════════════
//  재생 설정 일치 여부 대조 함수
// ═══════════════════════════════════════════════════
function isSettingsSame() {
  // 현재 UI 상의 설정값과 이전에 백업해둔 백업 상태값을 대조하여 하나라도 다르면 거짓(false)을 리턴합니다.
  return state.rawVoice === el.voiceSelect.value &&
         state.rawStyle === el.styleSelect.value &&
         state.rawRate === el.rateSlider.value &&
         state.rawPitch === el.pitchSlider.value &&
         state.rawReverb === el.reverbSlider.value &&
         state.rawSilenceBase === el.silenceBaseSlider.value &&
         state.rawSilencePunc === el.silencePuncSlider.value;
}

// ═══════════════════════════════════════════════════
//  현재 슬라이더 및 메뉴 설정을 상태(state)에 백업 기록
// ═══════════════════════════════════════════════════
function backupSettings(text) {
  state.rawText  = text;
  state.rawVoice = el.voiceSelect.value;
  state.rawStyle = el.styleSelect.value;
  state.rawRate  = el.rateSlider.value;
  state.rawPitch = el.pitchSlider.value;
  state.rawReverb = el.reverbSlider.value;
  state.rawSilenceBase = el.silenceBaseSlider.value;
  state.rawSilencePunc = el.silencePuncSlider.value;
}

// ═══════════════════════════════════════════════════
//  재생 컨트롤 (시작/중지/정지/재시작 4버튼 논리 적용)
// ═══════════════════════════════════════════════════

/**
 * [시작] 버튼 클릭 시 동작:
 * 1. 정지(일시정지) 상태(`isPaused`)이면서 입력창의 대본 및 목소리/슬라이더 설정이 변경되지 않은 경우: 멈췄던 문장부터 이어서 재생 (재개)
 * 2. 대사(텍스트 입력창 내용)가 바뀌었거나 목소리/슬라이더 수치가 변경되었거나 대기/중지 상태인 경우: 100% 다시 합성하여 처음부터 재생
 */
async function togglePlay() {
  if (state.isPlaying || state.isWorking || state.isSynthesizing) return; // 이미 실행 중이면 중복 실행 차단

  const currentInputText = el.textInput.value.trim();

  if (!currentInputText) {
    showToast("⚠️ 텍스트를 먼저 입력해주세요.", "error");
    return;
  }

  // 💡 일시정지 상태이면서, 입력창의 텍스트 및 각종 오디오 옵션들이 처음에 생성했던 백업 설정과 "완벽하게 같을 때만" [이어서 재생]을 지원합니다.
  // 사용자가 그 사이에 목소리를 바꿨거나, 슬라이더를 변경했다면 캐시를 무효화하고 처음부터 다시 선합성합니다.
  if (state.isPaused && currentInputText === state.rawText && isSettingsSame()) {
    // 1. 일시정지 ➡️ 재개 (이어서 재생 - 동일 텍스트 및 동일 설정일 때)
    state.isPaused  = false;
    state.isPlaying = true;
    state.isWorking = true;
    updateControlButtons();
    
    const chunk = state.chunks[state.currentIndex];
    setJobStatus("playing", {
      pct: (state.currentIndex / state.chunks.length) * 100,
      text: `🗣️ [이어서 낭독 중] "${chunk.text.slice(0, 45)}${chunk.text.length > 45 ? '...' : ''}"`
    });
    
    if (!el.audioPlayer.src && chunk.url) {
      el.audioPlayer.src = chunk.url;
    }
    el.audioPlayer.play();
  } else {
    // 2. 대기/중지 상태이거나 대사/설정이 변경된 경우 ➡️ 100% 선합성 루프 돌린 후 처음부터 재생 시작
    await startSequentialWork(currentInputText);
  }
}

/**
 * [정지] 버튼 클릭 시 동작 (일시정지 및 백그라운드 합성 즉각 취소):
 * - 현재까지 낭독된 음성 캐시를 보존한 채, 오디오 재생을 일시정지합니다.
 * - 진행 중이던 선합성 루프나 AbortController 신호를 차단합니다.
 */
function pausePlayback() {
  if (!state.isPlaying && !state.isWorking && !state.isSynthesizing) return;

  // 1. 오디오 재생 일시중지
  el.audioPlayer.pause();
  
  // 2. 현재 진행 중인 API 요청 및 비동기 루프 차단
  if (state.abortController) {
    state.abortController.abort();
    state.abortController = null;
  }
  
  state.isPlaying = false;
  state.isPaused  = true;
  state.isWorking = false;
  state.isSynthesizing = false;

  // 녹음 작업 진행 바 숨기기
  if (el.recordProgress) {
    el.recordProgress.style.display = "none";
  }
  
  // 현재 진행률 계산 및 표기
  const total = state.chunks.length || 1;
  const pct = (state.currentIndex / total) * 100;
  
  setJobStatus("paused", {
    pct: pct,
    text: "⏸️ 재생과 음성 합성을 정지했습니다. [시작]을 누르면 이어서 재생하고, [재시작]을 누르면 처음부터 다시 시작합니다."
  });
  
  updateControlButtons();
  showToast("⏸️ 재생 및 합성 정지", "info");
}

/**
 * [중지] 버튼 클릭 시 동작 (완전 중단 및 음성 조각 삭제):
 * - 재생을 완전히 멈추고 생성되었던 녹음된 음성 잔여 파일(Blob)을 소거한 후 0% 대기 상태로 초기화합니다.
 * - [중요] 사용자의 요구에 따라 이때 텍스트 입력난은 절대 지우지 않고 고스란히 유지합니다.
 *
 * @param {boolean} silent - true인 경우 중단 완료 토스트 알림을 억제합니다.
 */
function stopPlayback(silent = false) {
  // 1. 오디오 정지 및 바인딩 해제, 물리 디코더 리셋
  el.audioPlayer.pause();
  el.audioPlayer.src = ""; // 소스 강제 청소
  el.audioPlayer.removeAttribute('src');
  try {
    el.audioPlayer.load(); // 오디오 디코더 하드웨어 버퍼 완전 리셋
  } catch (e) {
    console.warn("오디오 하드웨어 버퍼 해제 실패:", e);
  }
  
  // 2. 실행 중인 비동기 fetch 네트워크 요청 강제 취소
  if (state.abortController) {
    state.abortController.abort();
    state.abortController = null;
  }
  
  // 3. 메모리 내의 임시 URL 리소스 및 녹음된 음성 잔여분(Blob) 해제 및 완전 삭제
  state.chunks.forEach(chunk => {
    if (chunk.url) {
      URL.revokeObjectURL(chunk.url);
    }
  });
  
  state.chunks            = [];
  state.currentIndex      = 0;
  state.isPlaying         = false;
  state.isPaused          = false;
  state.isWorking         = false;
  state.isSynthesizing    = false;
  
  // 캐시 대조용 설정 상태 초기화
  state.rawText           = "";
  state.rawVoice          = "";
  state.rawStyle          = "";
  state.rawRate           = "";
  state.rawPitch          = "";
  state.rawReverb         = "";
  state.rawSilenceBase    = "";
  state.rawSilencePunc    = "";

  // 녹음 진행 바 초기화 및 숨기기
  if (el.recordProgress) {
    el.recordProgress.style.display = "none";
    el.recordProgressFill.style.width = "0%";
    el.recordProgressPercent.textContent = "0%";
  }
  
  updateControlButtons(); // 버튼 활성화 상태 갱신
  setJobStatus("idle", { text: "텍스트를 입력하고 시작 버튼을 누르세요", pct: 0 });
  
  if (!silent) {
    showToast("⏹️ 작업을 중지하고 생성된 오디오 잔여분을 삭제했습니다.", "info");
  }
}

/**
 * 대본을 문장 단위로 분할하고, 100% 선합성을 완료한 뒤 순차적으로 재생을 개시하는 함수입니다.
 */
async function startSequentialWork(text) {
  // 1. 기존 변환 요청 취소 및 오디오 잔여 캐시 완전 삭제
  stopPlayback(true);
  
  // 2. 신규 재생 세션 ID 발급
  state.playSessionId++;
  const currentSessionId = state.playSessionId;

  // 3. 신규 재생을 시작하는 시점의 입력 대사 및 각종 옵션을 상태값에 기록합니다.
  backupSettings(text);
  
  // 4. 문장 큐 분할 구성
  state.chunks = splitTextIntoSentences(text);
  if (state.chunks.length === 0) {
    showToast("⚠️ 변환할 텍스트가 없습니다.", "error");
    return;
  }
  
  state.currentIndex = 0;
  state.isSynthesizing = true;
  updateControlButtons();
  
  // 🎙️ 녹음 작업 진행 바 활성화 및 0% 세팅
  if (el.recordProgress) {
    el.recordProgress.style.display = "block";
    el.recordProgressFill.style.width = "0%";
    el.recordProgressPercent.textContent = "0%";
  }
  
  setJobStatus("loading", {
    text: `🎙️ 음성 변환 대기 중... (0 / ${state.chunks.length} 문장 완료)`,
    pct: 0
  });
  
  let success = true;

  // 💡 선합성 루프: 소리가 나기 전에 모든 문장의 음성 데이터를 미리 완성합니다.
  for (let i = 0; i < state.chunks.length; i++) {
    // 중간에 멈춤, 중지 혹은 세션 번호가 바뀌었다면 즉시 루프 중단
    if (!state.isSynthesizing || currentSessionId !== state.playSessionId) {
      success = false;
      break;
    }

    const chunk = state.chunks[i];

    // 실시간 진행률(%) 계산 및 UI 갱신
    const progressPct = Math.round((i / state.chunks.length) * 100);
    if (el.recordProgressFill && el.recordProgressPercent) {
      el.recordProgressFill.style.width = `${progressPct}%`;
      el.recordProgressPercent.textContent = `${progressPct}%`;
    }
    setJobStatus("loading", {
      text: `🎙️ 음성 변환 중... (${i + 1} / ${state.chunks.length} 문장 완료)`,
      pct: progressPct
    });

    const blob = await requestChunkTTS(chunk.text);

    // 비동기 요청 복귀 후 세션 및 정지 여부 교차 검증
    if (!state.isSynthesizing || currentSessionId !== state.playSessionId) {
      if (blob) {
        console.log(`📡 [세션 불일치] index ${i}의 비동기 결과물(이전 잔여물)을 강제 폐기합니다.`);
      }
      success = false;
      break;
    }

    if (!blob) {
      showToast(`❌ ${i + 1}번째 문장 합성 실패로 작업을 중단합니다.`, "error");
      success = false;
      break;
    }

    chunk.blob = blob;
    chunk.url = URL.createObjectURL(blob);
  }

  // 💡 100% 합성이 성공적으로 마쳤을 때만 낭독(재생)을 개시합니다.
  if (success && state.isSynthesizing && currentSessionId === state.playSessionId) {
    state.isSynthesizing = false;
    state.isWorking = true;
    state.isPlaying = true;

    // 진행률 바 100% 도달 연출
    if (el.recordProgressFill && el.recordProgressPercent) {
      el.recordProgressFill.style.width = "100%";
      el.recordProgressPercent.textContent = "100%";
    }

    // 약간의 지연 시간(0.4초) 뒤 진행 바를 감추고 재생을 개시하여 안정적인 트랜지션을 제공합니다.
    setTimeout(() => {
      if (el.recordProgress) {
        el.recordProgress.style.display = "none";
      }
      playChunkAtIndex(0, currentSessionId);
    }, 400);

  } else {
    // 실패했거나 합성 도중 멈춘 경우
    state.isSynthesizing = false;
    if (el.recordProgress) {
      el.recordProgress.style.display = "none";
    }
  }
}

/**
 * 100% 선합성이 완료된 특정 인덱스의 로컬 오디오 데이터를 디코더에 물려 재생합니다.
 */
async function playChunkAtIndex(index, sessionId) {
  if (!state.isWorking || state.isPaused || index >= state.chunks.length || state.chunks.length === 0 || sessionId !== state.playSessionId) {
    return;
  }
  
  state.currentIndex = index;
  const chunk = state.chunks[index];

  if (!chunk.url) {
    showToast("⚠️ 재생 가능한 음성 파일이 존재하지 않습니다.", "error");
    stopPlayback();
    return;
  }
  
  el.audioPlayer.src = chunk.url;
  state.isPlaying = true;
  updateControlButtons(); // 재생 중이므로 컨트롤러 버튼 갱신
  
  setJobStatus("playing", {
    text: `🗣️ 낭독 중 (${index + 1}/${state.chunks.length}): "${chunk.text.slice(0, 45)}${chunk.text.length > 45 ? '...' : ''}"`,
    pct: (index / state.chunks.length) * 100
  });
  
  try {
    await el.audioPlayer.play();
  } catch (err) {
    console.error("자동 재생이 차단되었거나 재생 에러 발생:", err);
  }
}

/**
 * 백엔드 서버에 개별 문장 음성 합성을 요청합니다.
 */
async function requestChunkTTS(text) {
  // 기존 요청용 AbortController가 활성화 중인 경우 안전하게 취소하여 충돌 방지
  if (state.abortController) {
    state.abortController.abort();
  }
  state.abortController = new AbortController();
  const signal = state.abortController.signal;

  const rateVal  = parseInt(el.rateSlider.value);
  const rateStr  = rateVal >= 0 ? `+${rateVal}%` : `${rateVal}%`;

  const pitchVal = parseInt(el.pitchSlider.value);
  const pitchStr = pitchVal >= 0 ? `+${pitchVal}%` : `${pitchVal}%`;

  const volVal   = parseInt(el.volSlider.value);
  const volStr   = volVal >= 0 ? `+${volVal}%` : `${volVal}%`;

  const reverbVal = parseInt(el.reverbSlider.value);
  
  // 신규: 사용자가 지정한 무음 시간 값 파싱
  const silenceBase = parseFloat(el.silenceBaseSlider.value);
  const silencePunc = parseFloat(el.silencePuncSlider.value);

  console.log('[TTS] 요청 시작', { text, voice: state.selectedVoice, style: state.selectedStyle });
  try {
    // 요청 URL 뒤에 실시간 타임스탬프(?t=값)를 강제 추가하고, cache: "no-store" 옵션을 적용하여 브라우저 HTTP 디스크 캐시를 완벽 차단합니다.
    const res = await fetch(`${API_BASE}/api/tts?t=${Date.now()}`, {
      method:  "POST",
      cache:   "no-store",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({
        text:         text,
        voice_id:     state.selectedVoice,
        style:        state.selectedStyle,
        rate:         rateStr,
        pitch:        pitchStr,
        volume:       volStr,
        reverb:       reverbVal,
        silence_base: silenceBase, // 백엔드로 전송
        silence_punc: silencePunc  // 백엔드로 전송
      }),
      signal: signal
    });

    if (!res.ok) {
      const txt = await res.text();
      console.error('[TTS] 오류 응답', res.status, txt);
      throw new Error(txt || "TTS 요청 실패");
    }
    const blob = await res.blob();
    console.log('[TTS] 응답 성공, Blob 크기', blob.size);
    return blob;
  } catch (err) {
    console.error('[TTS] 요청 중 오류', err);
    throw err;
  }
}

/** 한 문장(개별 청크) 재생 완료 시 처리 */
function onAudioEnded() {
  if (state.isPaused || !state.isWorking) return;
  
  // 다음 문장 재생으로 이동 (현재 발급된 세션 ID를 그대로 흘려보냅니다)
  const nextIdx = state.currentIndex + 1;
  if (nextIdx < state.chunks.length) {
    playChunkAtIndex(nextIdx, state.playSessionId);
  } else {
    // 모든 텍스트 낭독 완료
    state.isPlaying         = false;
    state.isWorking         = false;
    updateControlButtons(); // 대기 상태로 제어기 리셋
    
    setJobStatus("done", {
      pct:  100,
      text: "전체 대본 낭독이 안전하게 완료되었습니다 ✅",
    });
    showToast("✅ 전체 낭독 완료!", "success");
  }
}

/** 실시간 재생 진행률 바 업데이트 (개별 청크 내에서의 미세 이동 포함) */
function onTimeUpdate() {
  if (!state.isPlaying || state.chunks.length === 0) return;
  const cur = el.audioPlayer.currentTime;
  const dur = el.audioPlayer.duration;
  if (!dur || isNaN(dur)) return;

  // 전체 문장 큐 대비 진행률 계산
  const basePct = (state.currentIndex / state.chunks.length) * 100;
  const chunkShare = 100 / state.chunks.length;
  const curPct = basePct + (cur / dur) * chunkShare;
  
  el.jobBarFill.style.width  = `${curPct}%`;
  el.jobTime.textContent     = `문장 ${state.currentIndex + 1}/${state.chunks.length} - [${formatTime(cur)} / ${formatTime(dur)}]`;
}

/** 초 → "m:ss" 형식 변환 */
function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * '시작', '중지', '정지', '재시작' 4개 버튼의 활성화/비활성화 상태를 상황에 따라 정밀하게 제어합니다.
 */
function updateControlButtons() {
  if (state.isPlaying || state.isWorking || state.isSynthesizing) {
    // 재생 중이거나 합성(녹음) 작업 중일 때
    el.btnStart.disabled       = true;  // 이미 작동 중이므로 시작 버튼 비활성화
    el.btnStop.disabled        = false; // '중지' (완전 중단 및 삭제) 가능하도록 활성화
    el.btnPause.disabled       = false; // '정지' (잠시 멈춤 - 일시정지) 가능하도록 활성화
    el.btnRestart.disabled = false; // 언제든 처음부터 재시작 가능
  } else if (state.isPaused) {
    // 일시정지(정지) 상태일 때
    el.btnStart.disabled       = false; // 누르면 끊긴 지점부터 이어서 재생하므로 활성화
    el.btnStop.disabled        = false; // '중지' (완전 초기화 리셋) 가능하므로 활성화
    el.btnPause.disabled       = true;  // 이미 정지(일시정지)되었으므로 비활성화
    el.btnRestart.disabled = false; // 처음부터 재시작 가능
  } else {
    // 대기(Idle) 또는 완료(Done) 상태일 때 (정지 완료 시)
    el.btnStart.disabled       = false; // 새로 낭독 시작 가능하므로 활성화
    el.btnStop.disabled        = true;  // 이미 중지되었으므로 비활성화
    el.btnPause.disabled       = true;  // 일시정지할 대상이 없으므로 비활성화
    el.btnRestart.disabled = false; // 언제든지 새로 기동 가능
  }
}

// ═══════════════════════════════════════════════════
//  WAV 다운로드 (모든 조각 오디오를 바이너리 레벨에서 병합)
// ═══════════════════════════════════════════════════
async function downloadCurrent() {
  const text = el.textInput.value.trim();
  if (!text) { 
    showToast("⚠️ 다운로드할 텍스트가 없습니다.", "error"); 
    return; 
  }
  console.log('[Download] 시작, 전체 문장 수', state.chunks.length || '(생성 전)');
  // 1. 만약 현재 로드된 문장 큐가 없다면 새로 생성해줍니다.
  if (state.chunks.length === 0) {
    state.chunks = splitTextIntoSentences(text);
    console.log('[Download] 문장 분할 완료, 개수', state.chunks.length);
  }
  
  showDlStatus(true, "음성 합성 파일을 취합 중입니다...");
  
  try {
    // 2. 아직 변환되지 않은 문장들을 일괄로 순차 합성
    for (let i = 0; i < state.chunks.length; i++) {
      const chunk = state.chunks[i];
      if (!chunk.blob) {
        console.log('[Download] 문장', i+1, '/', state.chunks.length, '요청 중');
        showDlStatus(true, `음성 생성 중… (${i + 1} / ${state.chunks.length} 문장 완료)`);
        const blob = await requestChunkTTS(chunk.text);
        if (!blob) {
          showToast("❌ 일부 문장 생성 실패로 다운로드를 취소합니다.", "error");
          showDlStatus(false);
          return;
        }
        chunk.blob = blob;
        chunk.url = URL.createObjectURL(blob);
        console.log('[Download] 문장', i+1, 'Blob 생성 완료, size', blob.size);
      }
    }
    
    // 3. 취합된 오디오 Blob 조각들을 WAV 포맷에 맞추어 바이너리 병합
    showDlStatus(true, "오디오 조각 파일을 병합하는 중입니다…");
    const blobs = state.chunks.map(c => c.blob);
    const finalBlob = await mergeWavBlobs(blobs);
    
    if (finalBlob) {
      saveBlob(finalBlob, `narration_${state.selectedVoice}_merged.wav`);
      showToast("🎵 병합된 WAV 파일 다운로드가 시작되었습니다!", "success");
      console.log('[Download] 최종 WAV Blob size', finalBlob.size);
    } else {
      console.error('[Download] 최종 Blob 생성 실패');
    }
  } catch (err) {
    console.error('[Download] 오류', err);
    showToast("❌ WAV 다운로드 병합 중 오류가 발생했습니다.", "error");
  } finally {
    showDlStatus(false);
  }
}

/**
 * 여러 개의 WAV Blob 오디오 데이터 배열을 포맷 손상 없이 하나로 병합합니다.
 */
function mergeWavBlobs(blobs) {
  return new Promise((resolve) => {
    // Blobs를 ArrayBuffer로 동시 변환
    const readers = blobs.map(blob => {
      return new Promise(res => {
        const reader = new FileReader();
        reader.onload = () => res(reader.result);
        reader.readAsArrayBuffer(blob);
      });
    });
    
    Promise.all(readers).then((buffers) => {
      if (buffers.length === 0) return resolve(null);
      if (buffers.length === 1) return resolve(new Blob([buffers[0]], { type: 'audio/wav' }));
      
      // 첫 번째 파일의 헤더(44바이트)를 기본 헤더로 복제
      const header = new Uint8Array(buffers[0].slice(0, 44));
      
      // 개별 WAV 파일들의 순수 PCM 데이터 크기 합산
      let totalDataLen = 0;
      for (let i = 0; i < buffers.length; i++) {
        totalDataLen += (buffers[i].byteLength - 44);
      }
      
      // RIFF 헤더 크기 재계산 (전체 파일 크기 - 8바이트)
      const fileLength = totalDataLen + 44 - 8;
      header[4] = fileLength & 0xFF;
      header[5] = (fileLength >> 8) & 0xFF;
      header[6] = (fileLength >> 16) & 0xFF;
      header[7] = (fileLength >> 24) & 0xFF;
      
      // data 청크 크기 재계산 (순수 데이터 부분 크기)
      header[40] = totalDataLen & 0xFF;
      header[41] = (totalDataLen >> 8) & 0xFF;
      header[42] = (totalDataLen >> 16) & 0xFF;
      header[43] = (totalDataLen >> 24) & 0xFF;
      
      // 조립할 결과물 바이트 배열 생성
      const result = new Uint8Array(44 + totalDataLen);
      result.set(header, 0); // 헤더 쓰기
      
      let offset = 44;
      for (let i = 0; i < buffers.length; i++) {
        const data = new Uint8Array(buffers[i].slice(44)); // 데이터 바이트 추출
        result.set(data, offset); // 이어 붙이기
        offset += data.length;
      }
      
      resolve(new Blob([result.buffer], { type: 'audio/wav' }));
    });
  });
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement("a");
  a.href     = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function showDlStatus(show, text = "") {
  el.downloadStatus.style.display = show ? "flex" : "none";
  if (text) el.downloadStatusText.textContent = text;
}

// ═══════════════════════════════════════════════════
//  토스트 알림 헬퍼
// ═══════════════════════════════════════════════════
function showToast(msg, type = "info", ms = 3000) {
  const t = document.createElement("div");
  t.className   = `toast toast-${type}`;
  t.textContent = msg;
  el.toastContainer.appendChild(t);
  setTimeout(() => {
    t.style.animation = "slideOutRight .3s ease forwards";
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ═══════════════════════════════════════════════════
//  서버 안전 종료 처리
// ═══════════════════════════════════════════════════
async function shutdownServer() {
  // UI 차단 (중복 클릭 방지)
  el.btnShutdown.disabled = true;

  // 상태 플래그 설정 & 진행 알림
  state.isServerShutdown = true;
  showToast("🔴 서버 종료 중...", "info");

  try {
    await fetch(`${API_BASE}/api/shutdown`, { method: "POST" });
  } catch (err) {
    console.error("Server shutdown error:", err);
    showToast("❌ 서버와 연결할 수 없습니다.", "error");
  } finally {
    // 무조건 종료 화면 표시
    renderShutdownPage();
    // UI 복구
    el.btnShutdown.disabled = false;
  }
}

function renderShutdownPage() {
  // 탭을 닫으려고 시도합니다. 브라우저 정책에 따라 차단될 경우 콘솔에 오류가 출력됩니다.
  try {
    // 먼저 빈 페이지로 이동해 브라우저가 탭 닫기를 허용하도록 시도합니다.
    location.replace('about:blank');
    window.close();
  } catch (e) {
    console.log('브라우저 보안으로 창 닫기 제한:', e);
  }

  document.body.innerHTML = `
    <div class="shutdown-container">
      <div class="shutdown-card">
        <div class="shutdown-logo-icon">
          <svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="app-icon app-icon-shutdown">
            <path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" x2="12" y1="2" y2="12"/>
          </svg>
        </div>
        <h1 class="shutdown-title">NarrationStudio 종료 완료</h1>
        <p class="shutdown-desc">백엔드 서버와 터미널 실행 창이 안전하게 모두 닫혔습니다.</p>
        <p class="shutdown-sub">이 브라우저 창(탭)은 이제 닫으셔도 괜찮습니다. 이용해 주셔서 감사합니다.</p>
        <button class="btn-close-window" onclick="window.close()">창 닫기</button>
      </div>
    </div>
  `;
}

// ═══════════════════════════════════════════════════
//  나레이션 스타일 프리셋 연동
// ═══════════════════════════════════════════════════
function selectStyle(id) {
  state.selectedStyle = id;
  
  const presets = {
    default: {
      rate: "0",
      pitch: "0",
      reverb: "0",
      silenceBase: "0.10",
      silencePunc: "0.05",
      desc: "기본 속도와 자연스러운 일반적인 호흡으로 텍스트를 낭독합니다."
    },
    documentary: {
      rate: "-8", 
      pitch: "-5", 
      reverb: "15", 
      silenceBase: "0.50",
      silencePunc: "0.15",
      desc: "🎬 묵직하고 신뢰감 있는 톤. 말하는 속도를 늦추고 문장 간 호흡을 길게 두어 중후한 깊이를 연출합니다."
    },
    news: {
      rate: "8",  
      pitch: "0",  
      reverb: "0",  
      silenceBase: "0.15",
      silencePunc: "0.03",
      desc: "📰 또렷하고 신속한 전달력. 문장 사이의 호흡을 정갈하게 통제하여 정확한 정보를 전달하는 뉴스 브리핑 톤입니다."
    },
    lively: {
      rate: "5",  
      pitch: "5",  
      reverb: "5",  
      silenceBase: "0.20",
      silencePunc: "0.02",
      desc: "✨ 활기차고 생동감 넘치는 대화식 리듬. 빠른 호흡 and 밝은 톤으로 대화하듯 편안하게 이야기를 풀어갑니다."
    }
  };
  
  const p = presets[id] || presets.default;
  
  el.rateSlider.value = p.rate;
  el.pitchSlider.value = p.pitch;
  el.reverbSlider.value = p.reverb; 
  el.silenceBaseSlider.value = p.silenceBase; // 프리셋 무음 시간 지정
  el.silencePuncSlider.value = p.silencePunc; // 프리셋 구두점 가산 지정
  
  updateAllSliders();
  
  if (el.styleDescBox) {
    el.styleDescBox.innerHTML = p.desc;
  }
  
  showToast(`🎭 "${id === 'default' ? '기본 낭독' : id === 'documentary' ? '다큐멘터리' : id === 'news' ? '뉴스' : '생기발랄'}" 프리셋 셋팅 완료`, "info");
}

// ═══════════════════════════════════════════════════
//  작업 재시작 및 전체 리셋 처리 (헤더 우측 버튼용)
//  [개선] 사용자의 텍스트 입력창은 삭제하지 않고 보존하여 편집 편의성을 지킵니다.
// ─────────────────────────────────────────────
function resetAllWork() {
  stopPlayback(true); // 리셋 시 중복 알림 토스트 억제
  
  // [보완] 사용자가 텍스트 창을 수동으로 편집하거나 지우기 전까지는 절대 자동으로 지우지 않습니다.
  // el.textInput.value = ""; // 텍스트를 지우던 구버전 코드를 주석 처리(삭제)하여 보존합니다.
  // el.charCount.textContent = "0";
  
  el.rateSlider.value = "0";
  el.pitchSlider.value = "0";
  el.reverbSlider.value = "0"; 
  el.silenceBaseSlider.value = "0.10"; // 리셋 시 기본 무음 시간 초기화 (0.10초)
  el.silencePuncSlider.value = "0.05"; // 리셋 시 구두점 가산 시간 초기화
  el.volSlider.value = "0";
  el.chunkSlider.value = "5000";
  updateAllSliders(); 
  
  el.styleSelect.value = "default";
  selectStyle("default");
  
  updateControlButtons();
  setJobStatus("idle", { text: "텍스트를 입력하고 시작 버튼을 누르세요", pct: 0 });
  
  showToast("🔄 텍스트 입력난은 유지한 채, 모든 오디오 설정만 깨끗하게 리셋하였습니다.", "success");
}

document.addEventListener("DOMContentLoaded", init);
