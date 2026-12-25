# PostPilot

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-muyanaicode-postpilot-af719316/badge.svg)](https://www.tensorblock.co/mcp/servers/github-muyanaicode-postpilot-af719316)

> 로컬 우선 멀티 플랫폼 게시 브라우저 확장 프로그램
> MultiPost-Extension 개인 포크 (Apache-2.0 라이선스)

[English](../README.md) | [中文](README-zh.md) | [日本語](README-jp.md) | [Français](README-fr.md) | [한국어](README-kr.md)

## 무엇인가

PostPilot 은 MultiPost-Extension 에서 갈라져 나온 개인용 브라우저 확장(Chrome/Edge, Manifest V3)이며, "압축해제된 확장 프로그램을 로드" 방식으로 로컬에서만 사용합니다.

- **로그인·가입·API 키 불필요**: 계정 체계가 없고, 계정 정보나 플랫폼 목록, 게시 결과를 외부로 전송하지 않으며, 원본의 온라인 서비스에 접속하지 않습니다.
- **클라우드 기능 미사용**: 원본의 웹 콘솔·온라인 에디터 진입점은 이 포크에서 제거했고, UI 와 게시 흐름은 모두 확장 내부에서 처리합니다.
- **플랫폼 로그인 상태는 브라우저의 것을 그대로 사용**: 확장은 각 플랫폼 편집기에 내용을 채워 넣기만 하며 **기본값은 임시저장(초안)** 입니다. 게시 여부는 플랫폼 화면에서 직접 확인합니다.
- **신뢰 도메인**: 명시적으로 허용한 사이트만 확장의 게시 API 를 호출할 수 있습니다. 기본 신뢰 도메인은 없습니다.

## 기능

- 동적 게시물·아티클·영상 세 가지 유형을 한 번에 편집해 여러 플랫폼으로 배포 (위챗 공식계정 / 영상채널 / 知乎 / 抖音 / 小紅書 / bilibili / 掘金 / CSDN / YouTube / LinkedIn 등). 微博, Instagram, Facebook 은 제외됩니다.
- 게시 전 플랫폼 규칙 점검(제목·본문·태그·이미지)과 선택적 AI 적응(자체 키로 OpenAI 호환 API 직접 연결 또는 자체 게이트웨이 사용).
- 로컬 에디터 + 게시 확인 팝업: 플랫폼별 탭 진행 상황 확인, 새로고침, 탭 닫기. 로그인 상태 점검과 연결 끊김 알림.
- 사용자 지정 Webhook 알림 (飞书 / WeCom / DingTalk 봇). 백그라운드에서 실행되며 어떤 웹 페이지도 열지 않습니다.
- 아티클 가져오기: 현재 페이지에서 본문과 커버를 추출해 편집 가능한 초안을 만듭니다.

## 설치 및 빌드

```bash
npx pnpm@10 install --frozen-lockfile
pnpm build            # 결과물: build/chrome-mv3-prod
```

Chrome/Edge → `chrome://extensions` → "개발자 모드" 활성화 → "압축해제된 확장 프로그램을 로드" → `build/chrome-mv3-prod` 선택.

개발 모드: `pnpm dev` 실행 후 `build/chrome-mv3-dev` 로드.

로컬 자체 점검: `node src/postpilot/selfcheck.ts`.

## 원본 및 라이선스

- 원본 프로젝트: [leaper-one/MultiPost-Extension](https://github.com/leaper-one/MultiPost-Extension)
- 원본과 이 포크는 모두 Apache-2.0 라이선스로 배포되며, 이 포크는 원본의 저작권 표시와 출처를 유지합니다. 자세한 내용은 [LICENSE](../LICENSE) 참고.
