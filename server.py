"""
NarrationStudio 백엔드 서버
- supertonic 라이브러리를 사용하여 로컬 온디바이스에서 감정 표현이 가능한 TTS를 구현합니다
- API 키 없이 로컬 CPU/GPU 리소스를 활용하여 고품질 TTS를 사용합니다
- FastAPI로 웹 서버를 구성하고, 프론트엔드와 통신합니다
"""

import asyncio          # 비동기 처리를 위한 라이브러리
import io               # 메모리 내 파일 처리
import re               # 정규표현식 (텍스트 분할 및 필터링)
import os               # 운영체제 및 프로세스 제어 라이브러리
import signal           # 프로세스 강제 종료 시그널 처리 라이브러리
from pathlib import Path

# FastAPI: 파이썬으로 웹 서버를 빠르게 만드는 프레임워크
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware  # 브라우저-서버 간 통신 허용
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles  # HTML, CSS, JS 파일 제공
from fastapi.concurrency import run_in_threadpool  # 무거운 CPU 바운드 작업을 스레드풀에서 실행하기 위함
from pydantic import BaseModel  # 요청 데이터 구조 정의

# supertonic: 로컬 온디바이스 감정 표현 TTS 라이브러리
from supertonic import TTS
import soundfile as sf  # 오디오 저장 및 메모리 버퍼 작성용 라이브러리
import numpy as np      # 오디오 수치 데이터 처리를 위한 수치 계산 라이브러리

# ───────────────────────────────────────────
# 앱 초기화
# ───────────────────────────────────────────
app = FastAPI(title="NarrationStudio API", version="1.0.0")

# CORS 설정: 브라우저에서 이 서버로 요청을 보낼 수 있도록 허용
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],   # 모든 주소에서 접근 허용
    allow_methods=["*"],   # 모든 HTTP 메서드 허용 (GET, POST 등)
    allow_headers=["*"],   # 모든 헤더 허용
)

# ───────────────────────────────────────────
# 사용 가능한 목소리 목록 정의
# ID는 app.js의 state.selectedVoice와 반드시 일치해야 합니다!
# ───────────────────────────────────────────
VOICES = [
    {
        "id": "F1",
        "name": "F1",
        "label": "F1 (여성 · 맑음)",
        "voice": "F1",
        "gender": "female",
        "lang": "ko",
        "emoji": "🎤",
        "description": "맑고 깨끗한 톤의 여성 목소리"
    },
    {
        "id": "F2",
        "name": "F2",
        "label": "F2 (여성 · 따뜻함)",
        "voice": "F2",
        "gender": "female",
        "lang": "ko",
        "emoji": "🎤",
        "description": "따뜻하고 상냥한 톤의 여성 목소리"
    },
    {
        "id": "F3",
        "name": "F3",
        "label": "F3 (여성 · 또렷함)",
        "voice": "F3",
        "gender": "female",
        "lang": "ko",
        "emoji": "🎤",
        "description": "또렷하고 자신감 넘치는 여성 목소리"
    },
    {
        "id": "F4",
        "name": "F4",
        "label": "F4 (여성 · 차분함)",
        "voice": "F4",
        "gender": "female",
        "lang": "ko",
        "emoji": "🎤",
        "description": "차분하고 지적인 느낌의 여성 목소리"
    },
    {
        "id": "F5",
        "name": "F5",
        "label": "F5 (여성 · 친근함)",
        "voice": "F5",
        "gender": "female",
        "lang": "ko",
        "emoji": "🎤",
        "description": "친근하고 자연스러운 일상 톤의 여성 목소리"
    },
    {
        "id": "M1",
        "name": "M1",
        "label": "M1 (남성 · 신뢰감)",
        "voice": "M1",
        "gender": "male",
        "lang": "ko",
        "emoji": "🎙️",
        "description": "신뢰감을 주는 차분한 한국어 남성 목소리"
    },
    {
        "id": "M2",
        "name": "M2",
        "label": "M2 (남성 · 부드러움)",
        "voice": "M2",
        "gender": "male",
        "lang": "ko",
        "emoji": "🎙️",
        "description": "부드럽고 감성적인 한국어 남성 목소리"
    },
    {
        "id": "M3",
        "name": "M3",
        "label": "M3 (남성 · 단호함)",
        "voice": "M3",
        "gender": "male",
        "lang": "ko",
        "emoji": "🎙️",
        "description": "힘 있고 단호한 어조의 남성 목소리"
    },
    {
        "id": "M4",
        "name": "M4",
        "label": "M4 (남성 · 저음/묵직)",
        "voice": "M4",
        "gender": "male",
        "lang": "ko",
        "emoji": "🎙️",
        "description": "중후하고 묵직한 중저음의 남성 목소리"
    },
    {
        "id": "M5",
        "name": "M5",
        "label": "M5 (남성 · 경쾌함)",
        "voice": "M5",
        "gender": "male",
        "lang": "ko",
        "emoji": "🎙️",
        "description": "경쾌하고 활기찬 톤의 남성 목소리"
    },
]

# 목소리 ID로 목소리 정보를 빠르게 찾는 딕셔너리
VOICE_MAP = {v["id"]: v for v in VOICES}

# Supertonic TTS 엔진을 로딩합니다. (최초 실행 시 모델 다운로드)
print("🤖 Supertonic TTS 모델을 초기화 중입니다...")
tts_engine = TTS(auto_download=True)
print("🤖 Supertonic TTS 모델이 성공적으로 로드되었습니다!")


# ───────────────────────────────────────────
# 요청 데이터 구조 정의 (Pydantic 모델)
# 프론트엔드에서 보내는 JSON 형식을 여기서 정의합니다
# ───────────────────────────────────────────

class SplitRequest(BaseModel):
    """텍스트 분할 요청"""
    text: str           # 분할할 텍스트
    max_chars: int = 500  # 문단 최대 글자 수 (기본 500)


class TTSRequest(BaseModel):
    """TTS 변환 요청 데이터 구조"""
    text: str                # 변환할 나레이션 텍스트
    voice_id: str = "M1"     # 사용할 목소리 캐릭터 ID (기본: M1)
    style: str    = "default"  # 나레이션 스타일 프리셋 (default, documentary, news, lively)
    rate: str    = "+0%"     # 재생 속도 변동 (edge-tts 형식: "+20%", "-10%")
    pitch: str   = "+0%"     # 음정 높낮이 조절
    volume: str  = "+0%"     # 소리 크기 조절 (무시되거나 기본값 적용)
    reverb: int  = 0         # 음성 울림 정도 (0 ~ 100)
    silence_base: float = 0.1  # 기본 무음 시간 (초)
    silence_punc: float = 0.05 # 구두점 가산 기본값 (하위 호환성 유지)


# ─────────────────────────────────────────────────────────────
# [개선] 고도화된 영어-한글 발음 번역기 및 대형 단어 사전
# ─────────────────────────────────────────────────────────────
# 알파벳 개별 발음 매핑 (대문자 약어 변환용)
ALPHABET_PRONUNCIATION = {
    'A': '에이', 'B': '비', 'C': '씨', 'D': '디', 'E': '이', 'F': '에프', 'G': '지',
    'H': '에이치', 'I': '아이', 'J': '제이', 'K': '케이', 'L': '엘', 'M': '엠', 'N': '엔',
    'O': '오', 'P': '피', 'Q': '큐', 'R': '알', 'S': '에스', 'T': '티', 'U': '유',
    'V': '브이', 'W': '더블유', 'X': '엑스', 'Y': '와이', 'Z': '제트'
}

# 자주 사용되는 영어 단어 및 기능어, 기술 용어의 매끄러운 한글 표기 대형 사전
COMMON_ENG_DICT = {
    # 1. IT 및 TTS 관련 전문 용어
    "studio": "스튜디오", "server": "서버", "app": "앱", "restart": "리스타트", 
    "shutdown": "셧다운", "voice": "보이스", "reverb": "리버브", "speed": "스피드", 
    "pitch": "피치", "volume": "볼륨", "beta": "베타", "supertonic": "수퍼토닉", 
    "super": "슈퍼", "tonic": "토닉", "narration": "나레이션", "file": "파일", 
    "folder": "폴더", "clear": "클리어", "delete": "딜리트", "save": "세이브", 
    "download": "다운로드", "mac": "맥", "python": "파이썬", "fastapi": "패스트에이피아이", 
    "uvicorn": "유비콘", "chrome": "크롬", "safari": "사파리", "local": "로컬", 
    "device": "디바이스", "sound": "사운드", "audio": "오디오", "wav": "웨이브", 
    "mp3": "엠피쓰리", "pcm": "피씨엠", "cpu": "씨피유", "gpu": "지피유", "onnx": "온넥스", 
    "active": "액티브", "status": "스테이터스", "online": "온라인", "offline": "오프라인", 
    "ready": "레디", "ok": "오케이", "error": "에러", "info": "인포", "success": "석세스", 
    "toast": "토스트", "range": "레인지", "slider": "슬라이더", "badge": "뱃지", "reset": "리셋", 
    "documentary": "다큐멘터리", "news": "뉴스", "lively": "라이블리", "default": "디폴트", 
    "tts": "티티에스", "api": "에이피아이", "html": "에이치티엠엘", "css": "씨에스에스", 
    "js": "제이에스", "pdf": "피디에프", "url": "유알엘", "ui": "유아이", "ux": "유엑스", 
    "pc": "피씨", "os": "오에스", "text": "텍스트", "antigravity": "안티그래비티", 
    "gemini": "제미니", "deepmind": "딥마인드", "google": "구글", "apple": "애플", 
    "microsoft": "마이크로소프트", "window": "윈도우", "windows": "윈도우즈", 
    "vokim": "보킴", "user": "유저", "test": "테스트", "testing": "테스팅",

    # 2. 자주 사용되는 영어 회화 및 기능 용어 (G2P 오차 방지)
    "the": "더", "of": "오브", "to": "투", "and": "앤드", "a": "어", "in": "인", 
    "is": "이즈", "it": "잇", "you": "유", "that": "댓", "he": "히", "was": "워즈", 
    "for": "포", "on": "온", "are": "아", "as": "에즈", "with": "위드", "his": "히즈", 
    "they": "데이", "i": "아이", "at": "애트", "be": "비", "this": "디스", "have": "해브", 
    "from": "프롬", "or": "오어", "one": "원", "had": "해드", "by": "바이", "word": "워드", 
    "but": "벗", "not": "낫", "what": "왓", "all": "올", "were": "웨어", "we": "위", 
    "when": "웬", "your": "유어", "can": "캔", "said": "세드", "there": "데어", "use": "유즈", 
    "an": "앤", "each": "이치", "which": "위치", "she": "쉬", "do": "두", "how": "하우", 
    "their": "데어", "if": "이프", "will": "윌", "up": "업", "other": "아더", "about": "어바웃", 
    "out": "아웃", "many": "매니", "then": "덴", "them": "뎀", "these": "디즈", "so": "쏘", 
    "some": "썸", "her": "허", "would": "우드", "make": "메이크", "like": "라이크", 
    "him": "힘", "into": "인투", "time": "타임", "has": "해즈", "look": "룩", "two": "투", 
    "more": "모어", "write": "라이트", "go": "고", "see": "시", "number": "넘버", 
    "no": "노", "way": "웨이", "could": "쿠드", "people": "피플", "my": "마이", 
    "than": "댄", "first": "퍼스트", "water": "워터", "been": "빈", "call": "콜", 
    "who": "후", "its": "잇츠", "now": "나우", "find": "파인드", "long": "롱", 
    "down": "다운", "day": "데이", "did": "디드", "get": "겟", "come": "컴", 
    "made": "메이드", "may": "메이", "part": "파트", "world": "월드", "hello": "헬로",
    "hi": "하이", "new": "뉴", "work": "워크", "take": "테이크", "place": "플레이스",
    "live": "라이브", "where": "웨어", "after": "애프터", "back": "백", "little": "리틀",
    "only": "온리", "round": "라운드", "man": "맨", "year": "이어", "came": "케임",
    "show": "쇼", "every": "에브리", "good": "굿", "me": "미", "give": "기브",
    "our": "아워", "under": "언더", "name": "네임", "very": "베리", "through": "스루",
    "just": "저스트", "form": "폼", "sentence": "센텐스", "great": "그레이트",
    "think": "싱크", "say": "세이", "help": "헬프", "low": "로우", "line": "라인",
    "differ": "디퍼", "turn": "턴", "cause": "코즈", "much": "머치", "mean": "민",
    "before": "비포", "move": "무브", "right": "라이트", "boy": "보이", "old": "올드",
    "too": "투", "same": "세임", "tell": "텔", "does": "더즈", "set": "셋",
    "three": "쓰리", "want": "원트", "air": "에어", "well": "웰", "also": "올쏘",
    "small": "스몰", "end": "엔드", "put": "풋", "home": "홈", "read": "리드",
    "hand": "핸드", "port": "포트", "large": "라지", "spell": "스펠", "add": "애드",
    "even": "이븐", "land": "랜드", "here": "히어", "must": "머스트", "big": "빅",
    "high": "하이", "such": "서치", "follow": "팔로우", "act": "액트", "why": "와이",
    "ask": "애스크", "men": "멘", "change": "체인지", "went": "웬트", "light": "라이트",
    "kind": "카인드", "off": "오프", "need": "니드", "house": "하우스", "picture": "픽처",
    "try": "트라이", "us": "어스", "again": "어게인", "animal": "애니멀", "point": "포인트",
    "mother": "마더", "near": "니어", "build": "빌드", "self": "셀프", "earth": "어스",
    "father": "파더"
}

def transliterate_english_word(word: str) -> str:
    """
    사전에 등록되지 않은 영어 단어를 한글 발음 표기법에 부합하도록 고도화된 규칙으로 음차 변환합니다.
    자음이 낱개로 쪼개져 어색한 '으', '으어' 발음이 되는 현상을 막기 위해, 모음과 받침용 자음 결합을 최우선 치환합니다.
    """
    w = word
    
    # 1. 특수 자모음 결합 및 빈출 접미사/접두사 음역 규칙 우선 적용
    w = w.replace("ation", "에이션")
    w = w.replace("tion", "션")
    w = w.replace("tive", "티브")
    w = w.replace("sion", "션")
    w = w.replace("ment", "먼트")
    w = w.replace("ight", "아이트")
    w = w.replace("ght", "트")
    w = w.replace("sh", "시")
    w = w.replace("ch", "치")
    w = w.replace("ph", "프")
    w = w.replace("wh", "화")
    w = w.replace("qu", "큐")
    w = w.replace("kn", "ㄴ")
    
    # [영어 발음 보강 핵심] ng, nk 결합 법칙 (받침 'ㅇ', 'ㅇㅋ' 처리로 '잉글리시', '뱅크' 등의 소리 보장)
    w = w.replace("ang", "앙")
    w = w.replace("ing", "잉")
    w = w.replace("ong", "옹")
    w = w.replace("ung", "웅")
    w = w.replace("eng", "엥")
    w = w.replace("ng", "ㅇ") # 단독 ng가 남을 경우에도 ㅇ 받침 역할 수행
    
    w = w.replace("ank", "앵크")
    w = w.replace("ink", "잉크")
    w = w.replace("onk", "옹크")
    w = w.replace("unk", "웅크")
    w = w.replace("enk", "엔크")
    
    # [영어 발음 보강 핵심] l 결합 법칙 (받침 'ㄹ' 처리로 '애플', '빌드' 등에서 부드럽게 발음되도록 개선)
    w = w.replace("ail", "에일")
    w = w.replace("eil", "에일")
    w = w.replace("eel", "일")
    w = w.replace("eal", "일")
    w = w.replace("oil", "오일")
    w = w.replace("oal", "올")
    w = w.replace("al", "알")
    w = w.replace("el", "엘")
    w = w.replace("il", "일")
    w = w.replace("ol", "올")
    w = w.replace("ul", "울")

    # [영어 발음 보강 핵심] m 결합 법칙 (받침 'ㅁ' 선제 처리)
    w = w.replace("am", "암")
    w = w.replace("em", "엠")
    w = w.replace("im", "임")
    w = w.replace("om", "옴")
    w = w.replace("um", "움")

    # [영어 발음 보강 핵심] n 결합 법칙 (받침 'ㄴ' 선제 처리)
    w = w.replace("an", "안")
    w = w.replace("en", "엔")
    w = w.replace("in", "인")
    w = w.replace("on", "온")
    w = w.replace("un", "운")
    
    # 2. 이중 모음 및 r-controlled 모음 규칙
    w = w.replace("ee", "이")
    w = w.replace("ea", "이")
    w = w.replace("oo", "우")
    w = w.replace("ou", "아우")
    w = w.replace("ow", "아우")
    w = w.replace("ai", "에이")
    w = w.replace("ay", "에이")
    w = w.replace("oi", "오이")
    w = w.replace("oy", "오이")
    
    # w + 모음 조합
    w = w.replace("wor", "워")
    w = w.replace("wa", "와")
    w = w.replace("wi", "위")
    w = w.replace("wo", "워")
    w = w.replace("we", "웨")
    
    # 단어 끝 er, or, ar 처리 (컴퓨터, 서버 등)
    if w.endswith("er"):
        w = w[:-2] + "어"
    elif w.endswith("or"):
        w = w[:-2] + "어"
    elif w.endswith("ar"):
        w = w[:-2] + "아"
        
    if w.endswith("y") and len(w) > 2:
        w = w[:-1] + "이"

    # 3. 개별 알파벳 기본 한글 대응 매핑
    mapping = {
        'a': '아', 'b': 'ㅂ', 'c': 'ㅋ', 'd': 'ㄷ', 'e': '에', 'f': 'ㅍ', 'g': 'ㄱ',
        'h': 'ㅎ', 'i': '이', 'o': '오', 'u': '우', 'p': 'ㅍ', 'q': 'ㅋ', 'r': 'ㄹ',
        's': 'ㅅ', 't': 'ㅌ', 'v': 'ㅂ', 'w': '우', 'x': 'ㄱㅅ', 'y': '이', 'z': 'ㅈ',
        'j': 'ㅈ', 'k': 'ㅋ', 'l': 'ㄹ', 'm': 'ㅁ', 'n': 'ㄴ', 'th': 'ㄷ'
    }
    
    # th 처리
    w = w.replace("th", "ㄷ")
    
    # 단어 내 문자 변환 (c, g 뒤에 모음 e,i,y 가 올 때의 소리 변화 대응)
    chars = []
    i = 0
    while i < len(w):
        char = w[i]
        if char == 'c' and i + 1 < len(w) and w[i+1] in ['e', 'i', 'y']:
            chars.append('ㅅ')
        elif char == 'g' and i + 1 < len(w) and w[i+1] in ['e', 'i', 'y']:
            chars.append('ㅈ')
        else:
            chars.append(mapping.get(char, char))
        i += 1
        
    res_str = "".join(chars)
    
    # 4. 자음 + 모음 초성 결합 규칙 (초성과 중성 조립)
    cho_jung_map = {
        "ㅂ아": "바", "ㅂ에": "베", "ㅂ이": "비", "ㅂ오": "보", "ㅂ우": "부", "ㅂ어": "버", "ㅂ으": "브",
        "ㅈ아": "자", "ㅈ에": "제", "ㅈ이": "지", "ㅈ오": "조", "ㅈ우": "주", "ㅈ어": "저", "ㅈ으": "즈",
        "ㄷ아": "다", "ㄷ에": "데", "ㄷ이": "디", "ㄷ오": "도", "ㄷ우": "두", "ㄷ어": "더", "ㄷ으": "드",
        "ㄱ아": "가", "ㄱ에": "게", "ㄱ이": "기", "ㄱ오": "고", "ㄱ우": "구", "ㄱ어": "거", "ㄱ으": "그",
        "ㅅ아": "사", "ㅅ에": "세", "ㅅ이": "시", "ㅅ오": "소", "ㅅ우": "수", "ㅅ어": "서", "ㅅ으": "스",
        "ㅋ아": "카", "ㅋ에": "케", "ㅋ이": "키", "ㅋ오": "코", "ㅋ우": "쿠", "ㅋ어": "커", "ㅋ으": "크",
        "ㅌ아": "타", "ㅌ에": "테", "ㅌ이": "티", "ㅌ오": "토", "ㅌ우": "투", "ㅌ어": "터", "ㅌ으": "트",
        "ㅍ아": "파", "ㅍ에": "페", "ㅍ이": "피", "ㅍ오": "포", "ㅍ우": "푸", "ㅍ어": "퍼", "ㅍ으": "프",
        "ㅎ아": "하", "ㅎ에": "헤", "ㅎ이": "히", "ㅎ오": "호", "ㅎ우": "후", "ㅎ어": "허", "ㅎ으": "흐",
        "ㄹ아": "라", "ㄹ에": "레", "ㄹ이": "리", "ㄹ오": "로", "ㄹ우": "루", "ㄹ어": "러", "ㄹ으": "르",
        "ㅁ아": "마", "ㅁ에": "메", "ㅁ이": "미", "ㅁ오": "모", "ㅁ우": "무", "ㅁ어": "머", "ㅁ으": "므",
        "ㄴ아": "나", "ㄴ에": "네", "ㄴ이": "니", "ㄴ오": "노", "ㄴ우": "누", "ㄴ어": "너", "ㄴ으": "느",
    }
    
    for k, v in cho_jung_map.items():
        res_str = res_str.replace(k, v)
        
    # 조립되지 못하고 단독으로 남은 자음들에 'ㅡ'를 붙여 한글 음절로 변환
    jamo_to_syllable = {
        'ㅂ': '브', 'ㅈ': '즈', 'ㄷ': '드', 'ㄱ': '그', 'ㅅ': '스', 'ㅋ': '크',
        'ㅌ': '트', 'ㅍ': '프', 'ㅎ': '흐', 'ㄹ': '르', 'ㅁ': '므', 'ㄴ': '느'
    }
    
    res_list = []
    for char in res_str:
        res_list.append(jamo_to_syllable.get(char, char))
    res_str = "".join(res_list)
    
    # 5. 종성(받침) 결합 및 한국어 외래어 표기 보정
    vowels = ['아', '에', '이', '오', '우', '어', '여', '야', '바', '카', '다', '파', '가', '하', '자', '라', '사', '타', '마', '나',
              '베', '케', '데', '페', '게', '헤', '제', '레', '세', '테', '메', '네',
              '비', '키', '디', '피', '기', '히', '지', '리', '시', '티', '미', '니',
              '보', '코', '도', '포', '고', '호', '조', '로', '소', '토', '모', '노',
              '부', '쿠', '두', '푸', '구', '후', '주', '루', '수', '투', '무', '누', '셔', '러', '머', '너', '버', '저', '더', '거', '서', '터', '퍼', '허']
              
    for v in vowels:
        res_str = res_str.replace(f"{v}느", chr(ord(v[0]) + 4))   # ㄴ 받침
        res_str = res_str.replace(f"{v}므", chr(ord(v[0]) + 16))  # ㅁ 받침
        res_str = res_str.replace(f"{v}르", chr(ord(v[0]) + 8))   # ㄹ 받침
        res_str = res_str.replace(f"{v}브", chr(ord(v[0]) + 17))  # ㅂ 받침
        res_str = res_str.replace(f"{v}스", chr(ord(v[0]) + 19))  # ㅅ 받침
        res_str = res_str.replace(f"{v}크", chr(ord(v[0]) + 1))   # ㄱ 받침
        res_str = res_str.replace(f"{v}그", chr(ord(v[0]) + 1))   # ㄱ 받침
        res_str = res_str.replace(f"{v}트", chr(ord(v[0]) + 20))  # ㅌ 받침
        
    # 6. 추가적인 어색한 발음 쌍 교정 (사후 보정 규칙)
    res_str = res_str.replace("으어", "어")
    res_str = res_str.replace("아아", "아")
    res_str = res_str.replace("이이", "이")
    res_str = res_str.replace("우우", "우")
    res_str = res_str.replace("에에", "에")
    res_str = res_str.replace("브드", "브랜드")
    
    return res_str

def convert_english_to_korean(text: str) -> str:
    """
    텍스트 내의 모든 영어 단어들을 한글 발음으로 변환합니다.
    """
    def replace_match(match):
        word = match.group(0)
        word_lower = word.lower()
        
        # 1. 1순위: 사전에 존재하는 단어인지 확인
        if word_lower in COMMON_ENG_DICT:
            return COMMON_ENG_DICT[word_lower]
            
        # 2. 2순위: 2글자 이상의 대문자 약어는 한 글자씩 알파벳 발음으로 표기 (예: TTS -> 티티에스)
        if word.isupper() and len(word) >= 2:
            return "".join([ALPHABET_PRONUNCIATION.get(c, c) for c in word])
            
        # 3. 3순위: 음차 변환기 적용
        return transliterate_english_word(word_lower)
        
    # 알파벳만으로 구성된 단어를 매칭합니다.
    return re.sub(r'[a-zA-Z]+', replace_match, text)


# ─────────────────────────────────────────────────────────────
# 텍스트 클리닝 함수 (별표 등 낭독 방지)
# ─────────────────────────────────────────────────────────────
def clean_text(text: str) -> str:
    """
    TTS 엔진이 낭독하지 않고 그대로 '별표' 등으로 읽어버리는 
    불필요한 특수 문자(*, _, ~, #, ` 등)를 제거하거나 공백으로 대체합니다.
    Supertonic 감정 효과 태그 (<laugh>, <breath>, <sigh>)는 임시 보존한 뒤
    텍스트 내의 모든 영어를 한국어 발음으로 변환하고, 쉼표 개수에 맞춘 호흡 태그 삽입,
    문장부호 뒤 공백 강제 등을 통해 자연스러운 음성 합성을 지원합니다.
    """
    if not text:
        return ""
    
    # 1. 수퍼토닉 감정 태그 임시 대피 (보존할 태그들)
    # 영어 한글화 및 특수 기호 제거 시 훼손을 차단하기 위해 
    # 플레이스홀더를 영어나 특수 언더바 기호(_)를 사용하지 않고 한글과 숫자로만 구성합니다.
    preserved_tags = ["<laugh>", "<breath>", "<sigh>"]
    temp_placeholders = {}
    for idx, tag in enumerate(preserved_tags):
        placeholder = f"▩태그대피{idx}▩"
        temp_placeholders[placeholder] = tag
        # 대소문자 구분 없이 치환
        text = re.sub(re.escape(tag), placeholder, text, flags=re.IGNORECASE)
    
    # 2. 영어 단어를 한글 발음으로 변환
    text = convert_english_to_korean(text)
    
    # 3. 마크다운 장식용 특수문자 제거 (*강조* -> 강조, **굵게** -> 굵게)
    text = re.sub(r'[*_~#`=]', '', text)
    
    # 4. 따옴표 제거 (이중 낭독 오류나 비정상 억양 유발 방지)
    text = re.sub(r'[\'\"”“‘’]', ' ', text)
    
    # 5. 괄호 및 낭독에 방해가 되는 특수 기호를 공백으로 변환 (꺾쇠괄호는 수퍼토닉 태그가 대피했으므로 일반 꺾쇠만 처리)
    text = re.sub(r'[\[\]\{\}\<\>\^]', ' ', text)
    
    # 6. 다중 문장부호 정형화 (쉼표와 온점을 제외한 느낌표, 물음표 등)
    text = re.sub(r'\!{2,}', '!', text)
    text = re.sub(r'\?{2,}', '?', text)
    
    # 7. 연속된 공백을 단일 공백으로 치환하고 양끝 공백 제거
    text = re.sub(r'\s+', ' ', text).strip()
    
    # 8. 임시 대피시켰던 태그 원복
    for placeholder, tag in temp_placeholders.items():
        text = text.replace(placeholder, tag)
        
    # 9. 문장부호 뒤 공백 강제 삽입 (Supertonic의 문장 분할 최적화 및 이중 낭독 방지)
    text = re.sub(r'(?<=[.!?。！？,，])(?=[^\s.!?。！？,，])', ' ', text)
    
    # 10. 감정 표현 태그 앞뒤에 공백을 강제 삽입
    text = re.sub(r'\s*(<(?:breath|sigh|laugh)>)\s*', r' \1 ', text)
    
    # 11. 텍스트의 맨 처음이나 맨 끝에 있는 표현 태그 제거 (태그 단독 시작/종료 시 기계음 오류 방지)
    text = text.strip()
    while True:
        start_len = len(text)
        text = re.sub(r'^(<(?:breath|sigh|laugh)>)\s*', '', text)
        text = re.sub(r'\s*(<(?:breath|sigh|laugh)>)$', '', text)
        text = text.strip()
        if len(text) == start_len:
            break
            
    return text


# ─────────────────────────────────────────────────────────────
# [개선] 문장과 구두점을 정교하게 쪼개는 헬퍼 함수
# ─────────────────────────────────────────────────────────────
def split_text_with_punctuation(text: str):
    """
    텍스트를 문장 텍스트와 그 문장 뒤에 나오는 구두점(마침표, 쉼표, 느낌표 등) 세트로 쪼갭니다.
    스페이스 공백으로 단어가 개별적으로 쪼개져 뚝뚝 끊기는 현상을 완벽히 방지합니다.
    """
    if not text.strip():
        return []
        
    # 공백(\s)을 제외하고, 문장부호들만 기준으로 자릅니다.
    # 뒤에 따라오는 공백까지 포함해서 매칭하여 구두점으로 취급합니다.
    pattern = r'([.,!?。！？，、…]+\s*)'
    parts = re.split(pattern, text)
    
    chunks = []
    i = 0
    while i < len(parts):
        chunk_text = parts[i].strip()
        punc = ""
        if i + 1 < len(parts):
            punc = parts[i + 1]
            
        # 텍스트가 존재하는 경우에만 청크에 삽입
        if chunk_text:
            chunks.append((chunk_text, punc))
        elif punc and chunks:
            # 텍스트는 없고 구두점만 연속해서 나온 경우 직전 문장에 구두점을 합쳐줍니다.
            prev_text, prev_punc = chunks[-1]
            chunks[-1] = (prev_text, prev_punc + punc)
            
        i += 2
        
    return chunks


# ─────────────────────────────────────────────────────────────
# [개선] 구두점 개수에 따른 정교한 물리적 묵음 시간 계산기
# ─────────────────────────────────────────────────────────────
def get_silence_duration(punc: str, silence_base: float = 0.1, silence_punc: float = 0.05) -> float:
    """
    구두점의 종류와 연속 개수를 분석하여 쉬어갈 실제 묵음 시간(초)을 결정합니다.
    기본값과 구두점 가산값을 함께 반영합니다.
    """
    if not punc:
        return max(0.0, silence_base)

    clean_punc = re.sub(r'\s+', '', punc)
    if not clean_punc:
        return max(0.0, silence_base)

    dots = len(re.findall(r'[.!?。！？]', clean_punc))
    commas = len(re.findall(r'[,，、]', clean_punc))

    # 구두점 개수에 따라 가산량을 적용하고, 슬라이더 값이 있으면 그 값으로 조절합니다.
    extra = (dots * silence_punc) + (commas * (silence_punc * 0.6))
    return max(0.0, silence_base + extra)


# ─────────────────────────────────────────────────────────────
# 텍스트 기반 자연스러운 호흡(break) 조절 함수 (Supertonic 최적화)
# ─────────────────────────────────────────────────────────────
def optimize_text_flow(text: str, style: str) -> str:
    """
    TTS 엔진이 문장 구조와 공백을 기반으로
    스스로 가장 자연스러운 숨쉬기 간격(Pause)과 억양을 잡도록 텍스트를 최적화합니다.
    """
    if not text.strip():
        return ""

    # 1. 2개 이상의 연속된 줄바꿈(\n\n)을 문단 구분용 임시 토큰으로 치환
    text_normalized = text.replace('\r\n', '\n')
    text_normalized = re.sub(r'\n\s*\n', ' ▩문단구분▩ ', text_normalized)

    # 2. 클리닝 적용 (영어 한글화, 마크다운 제거, 특수문자 제거 등)
    cleaned = clean_text(text_normalized)
    if not cleaned:
        return ""

    # 3. 단일 줄바꿈(\n)은 단어가 붙어버리는 현상을 막기 위해 단일 공백으로 치환
    cleaned = cleaned.replace('\n', ' ')

    # 4. 문단 구분 플레이스홀더를 수퍼토닉 호흡 태그 <breath> 로 원복 치환
    cleaned = cleaned.replace('▩문단구분▩', ' <breath> ')

    # 5. 불필요하게 겹친 연속 공백 단일화 및 좌우 공백 정리
    result = re.sub(r'\s+', ' ', cleaned).strip()
    
    # 6. 맨 처음이나 맨 끝에 홀로 남게 된 표현 태그 재차 정리 (안정성 강화)
    while True:
        start_len = len(result)
        result = re.sub(r'^(<(?:breath|sigh|laugh)>)\s*', '', result)
        result = re.sub(r'\s*(<(?:breath|sigh|laugh)>)$', '', result)
        result = result.strip()
        if len(result) == start_len:
            break
            
    return result


# ─────────────────────────────────────────────────────────────
# 텍스트 분할 함수
# 긴 텍스트를 max_chars 이하의 문단들로 자동 분할합니다
# ─────────────────────────────────────────────────────────────
def split_text_into_paragraphs(text: str, max_chars: int = 500):
    """
    텍스트를 문단 단위로 분할합니다.

    1단계: 빈 줄(\\n\\n)을 기준으로 1차 분할
    2단계: max_chars 이하이면 그대로 사용
    3단계: max_chars 초과하면 문장 단위로 추가 분할
    """
    if not text.strip():
        return []

    raw_paragraphs = re.split(r'\n\s*\n', text.strip())
    result = []
    para_index = 1

    for para in raw_paragraphs:
        para = para.strip()
        if not para:
            continue

        if len(para) <= max_chars:
            result.append({
                "index": para_index,
                "text": para,
                "char_count": len(para)
            })
            para_index += 1
        else:
            sentences = re.split(r'(?<=[.!?。！？])\s+', para)
            current_chunk = ""

            for sentence in sentences:
                if len(current_chunk) + len(sentence) <= max_chars:
                    current_chunk += (" " if current_chunk else "") + sentence
                else:
                    if current_chunk:
                        result.append({
                            "index": para_index,
                            "text": current_chunk.strip(),
                            "char_count": len(current_chunk)
                        })
                        para_index += 1
                    current_chunk = sentence

            if current_chunk:
                result.append({
                    "index": para_index,
                    "text": current_chunk.strip(),
                    "char_count": len(current_chunk)
                })
                para_index += 1

    return result


# ─────────────────────────────────────────────────────────────
# speed 값을 edge-tts rate 문자열로 변환
# ─────────────────────────────────────────────────────────────
def speed_to_rate(speed: float) -> str:
    pct = round((speed - 1.0) * 100)
    if pct >= 0:
        return f"+{pct}%"
    else:
        return f"{pct}%"


# ───────────────────────────────────────────
# API 엔드포인트 (라우트) 정의
# ───────────────────────────────────────────

@app.get("/api/health")
async def health_check():
    """서버 상태 확인용 엔드포인트"""
    return {
        "status": "ok",
        "engine_ready": True,
        "message": "NarrationStudio 서버가 실행 중입니다! 🎙️"
    }


@app.get("/api/voices")
async def get_voices():
    """사용 가능한 목소리 목록을 반환합니다"""
    return {"voices": VOICES}


@app.post("/api/split")
async def split_text(req: SplitRequest):
    """텍스트를 문단 단위로 분할하여 반환합니다"""
    paragraphs = split_text_into_paragraphs(req.text, req.max_chars)
    return {
        "paragraphs": paragraphs,
        "total": len(paragraphs),
        "total_chars": sum(p["char_count"] for p in paragraphs)
    }


def pitch_shift_numpy(wav: np.ndarray, pitch_factor: float) -> np.ndarray:
    """Numpy 선형 보간을 사용하여 음정(Pitch)을 변조합니다"""
    if pitch_factor == 1.0 or pitch_factor <= 0:
        return wav
    
    wav_flat = wav.squeeze()
    n_samples = len(wav_flat)
    new_n_samples = int(n_samples / pitch_factor)
    if new_n_samples <= 0:
        return wav
    
    old_indices = np.arange(n_samples)
    new_indices = np.linspace(0, n_samples - 1, new_n_samples)
    shifted_wav = np.interp(new_indices, old_indices, wav_flat)
    
    return np.expand_dims(shifted_wav, axis=0)


def apply_echo(wav: np.ndarray, sample_rate: int, delay_ms: float, feedback: float) -> np.ndarray:
    """Numpy 지연(Delay) 배열 합성을 통해 잔향(Reverb) 효과를 생성합니다"""
    if feedback <= 0:
        return wav
    
    wav_flat = wav.squeeze()
    delay_samples = int(sample_rate * (delay_ms / 1000.0))
    if delay_samples <= 0:
        return wav
    
    tail_samples = delay_samples * 5
    out = np.zeros(len(wav_flat) + tail_samples, dtype=np.float32)
    out[:len(wav_flat)] = wav_flat
    
    for i in range(delay_samples, len(out)):
        out[i] = out[i] + out[i - delay_samples] * feedback
        
    max_val = np.max(np.abs(out))
    if max_val > 1.0:
        out = out / max_val
        
    return np.expand_dims(out, axis=0)


def parse_pitch_to_factor(pitch_str: str) -> float:
    try:
        pct = int(re.sub(r'[^-\d]', '', pitch_str))
        factor = 1.0 + (pct / 100.0)
        return max(0.7, min(1.4, factor))
    except Exception:
        return 1.0


def parse_rate_to_speed(rate_str: str) -> float:
    try:
        pct = int(re.sub(r'[^-\d]', '', rate_str))
        speed = 1.05 + (pct / 100.0)
        return max(0.7, min(2.0, speed))
    except Exception:
        return 1.05


@app.post("/api/tts")
async def text_to_speech(req: TTSRequest):
    """
    텍스트를 음성 파일(WAV)로 변환하여 스트리밍으로 반환합니다.

    동작 방식 (물리적 무음 병합 띄어 읽기 적용):
    1. 텍스트를 마침표 및 쉼표 기준으로 세밀하게 문장 청크로 분할합니다.
    2. 각 문장 청크별로 TTS 엔진을 실행하여 음성을 합성합니다.
    3. 구분 기호 개수(마침표 1~3개, 쉼표 1~3개)에 맞춘 묵음 배열(Silence Array)을 각 문장 사이에 삽입합니다.
    4. Numpy 병합을 통해 하나의 Wav 음원으로 합쳐 브라우저로 전송합니다. (이중 낭독 버그 완벽 차단)
    """
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="텍스트를 입력해주세요.")

    # 텍스트 정제 및 끊어 읽기 최적화 (영어 한글화 및 기호 처리가 완료됩니다)
    processed_text = optimize_text_flow(req.text.strip(), req.style)

    # 최종 유효 글자 검사
    cleaned_check = re.sub(r'<(?:breath|sigh|laugh)>', '', processed_text).strip()
    if not cleaned_check:
        print("⚠️ [TTS INPUT WARNING]: 텍스트가 비어 있거나 표현 태그만 감지되었습니다. 묵음 처리 오디오를 반환합니다.")
        sample_rate = 44100
        silence_wav = np.zeros((1, int(0.1 * sample_rate)), dtype=np.float32)
        audio_buffer = io.BytesIO()
        sf.write(audio_buffer, silence_wav.squeeze(), sample_rate, format='WAV', subtype='PCM_16')
        audio_buffer.seek(0)
        return StreamingResponse(
            audio_buffer,
            media_type="audio/wav",
            headers={
                "Content-Disposition": 'attachment; filename="silence.wav"',
                "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                "Pragma": "no-cache",
                "Expires": "0"
            }
        )

    # 목소리 캐릭터 정보 획득 (디폴트 M1)
    voice_info = VOICE_MAP.get(req.voice_id) or VOICE_MAP["M1"]
    voice_name = voice_info["voice"]

    try:
        # 슬라이더 속도 및 피치 팩터 변환
        base_speed = parse_rate_to_speed(req.rate)
        pitch_factor = parse_pitch_to_factor(req.pitch)

        # 피치 변조 시 일어나는 속도 변화를 Supertonic 스피드로 사전 상쇄 처리
        requested_speed = base_speed / pitch_factor
        requested_speed = max(0.7, min(2.0, requested_speed))

        # 1. Supertonic voice_style 가져오기
        voice_style = await run_in_threadpool(tts_engine.get_voice_style, voice_name)

        # 2. 문장 및 구두점 분할
        sentence_chunks = split_text_with_punctuation(processed_text)
        
        sample_rate = tts_engine.sample_rate
        wav_list = []

        print("=" * 60)
        print(f"DEBUG [TTS CHUNKS COUNT]: {len(sentence_chunks)}")
        print("=" * 60)

        # 3. 각 문장 청크별 음성 합성 수행 및 물리적 묵음 삽입
        for idx, (chunk_text, punc) in enumerate(sentence_chunks):
            # 문장부호 및 표현 태그 전처리 재점검
            chunk_text = chunk_text.strip()
            
            # 태그만 남거나 내용이 없으면 스킵하고 묵음만 연결
            chunk_check = re.sub(r'<(?:breath|sigh|laugh)>', '', chunk_text).strip()
            if not chunk_check:
                if idx < len(sentence_chunks) - 1:
                    clean_punc = re.sub(r'\s+', '', punc)
                    silence_sec = get_silence_duration(clean_punc, req.silence_base, req.silence_punc)

                    silence = np.zeros((1, int(silence_sec * sample_rate)), dtype=np.float32)
                    wav_list.append(silence)
                continue

            print(f" -> Synth chunk [{idx+1}/{len(sentence_chunks)}]: '{chunk_text}' (punc: '{punc.strip()}')")

            # Supertonic 합성 실행
            chunk_wav, dur = await run_in_threadpool(
                tts_engine.synthesize,
                chunk_text,
                voice_style=voice_style,
                lang="ko",
                speed=requested_speed,
                silence_duration=0.05  # 단일 문장 내부의 기본 쉼은 조밀하게 제한
            )
            
            wav_list.append(chunk_wav)

            # 마지막 청크가 아니면 구두점 종류에 걸맞은 무음 오디오 추가
            if idx < len(sentence_chunks) - 1:
                clean_punc = re.sub(r'\s+', '', punc)
                silence_sec = get_silence_duration(clean_punc, req.silence_base, req.silence_punc)

                silence = np.zeros((1, int(silence_sec * sample_rate)), dtype=np.float32)
                wav_list.append(silence)

        # 4. 만약 생성된 웨이브 리스트가 없으면 0.1초 묵음 반환
        if not wav_list:
            wav = np.zeros((1, int(0.1 * sample_rate)), dtype=np.float32)
        else:
            # 하나의 WAV 배열로 병합
            wav = np.concatenate(wav_list, axis=1)

        # 5. 오디오 후처리 (DSP 필터)
        # 5-1. 피치 변조 수행
        if pitch_factor != 1.0:
            wav = await run_in_threadpool(pitch_shift_numpy, wav, pitch_factor)

        # 5-2. 음성의 울림 (Reverb/Echo) 처리
        if req.reverb > 0:
            delay_ms = 120.0 + (req.reverb / 100.0) * 130.0
            feedback = (req.reverb / 100.0) * 0.45
            wav = await run_in_threadpool(apply_echo, wav, sample_rate, delay_ms, feedback)

        # 6. 메모리 상에서 WAV 파일 바이너리로 인코딩
        audio_buffer = io.BytesIO()
        await run_in_threadpool(
            sf.write,
            audio_buffer,
            wav.squeeze(),
            sample_rate,
            format='WAV',
            subtype='PCM_16'
        )
        audio_buffer.seek(0)

        # WAV 데이터를 브라우저로 스트리밍 전송 (브라우저 및 프록시 캐시 강제 무력화 헤더 탑재)
        return StreamingResponse(
            audio_buffer,
            media_type="audio/wav",
            headers={
                "Content-Disposition": f'attachment; filename="narration_{req.voice_id}.wav"',
                "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
                "Pragma": "no-cache",
                "Expires": "0"
            }
        )

    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"TTS 변환 실패: {str(e)}")


@app.post("/api/shutdown")
async def shutdown_server():
    """백엔드 서버 프로세스를 안전하게 종료하는 엔드포인트"""
    def terminate():
        close_tabs_script = """
        try
            tell application "Google Chrome"
                repeat with w in windows
                    repeat with t in tabs of w
                        if URL of t contains "localhost:7788" then
                            close t
                        end if
                    end repeat
                end repeat
            end tell
        end try
        try
            tell application "Safari"
                repeat with w in windows
                    repeat with t in tabs of w
                        if URL of t contains "localhost:7788" then
                            close t
                        end if
                    end repeat
                end repeat
            end tell
        end try
        """
        try:
            import subprocess
            subprocess.run(["osascript", "-e", close_tabs_script], capture_output=True)
            print("📡 [Auto Clean] NarrationStudio 브라우저 탭을 강제 종료 처리했습니다.")
        except Exception as e:
            print(f"⚠️ [Auto Clean] 브라우저 탭 종료 중 오류 발생: {e}")

        os._exit(0)

    # 즉시 종료 로직 실행
    terminate()
    return {"status": "ok", "message": "서버가 종료됩니다."}



# ───────────────────────────────────────────
# 정적 파일 제공 (HTML, CSS, JS)
# ───────────────────────────────────────────
BASE_DIR = Path(__file__).parent
app.mount("/", StaticFiles(directory=str(BASE_DIR), html=True), name="static")


# ───────────────────────────────────────────
# 서버 직접 실행
# ───────────────────────────────────────────
if __name__ == "__main__":
    import uvicorn

    print("=" * 50)
    print("🎙️  NarrationStudio 서버 시작!")
    print("=" * 50)
    print("📡 서버 주소: http://localhost:7788")
    print("⛔ 종료하려면 Ctrl+C 를 누르세요")
    print("=" * 50)

    uvicorn.run(
        "server:app",
        host="127.0.0.1",
        port=7788,
        reload=False
    )
