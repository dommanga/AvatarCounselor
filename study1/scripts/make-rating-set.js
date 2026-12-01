// Phase 7b-1a: the 10 Q2 answers the researcher rates (S / TA / R, 1-5) to calibrate Stage 1.
// = the 6 corpus q2 answers + 4 new ones written for this purpose (varied quality, different topics from the corpus).
// Writes ../experiment/calibration/q2_rating_set.json. No model rating and no intended-profile hint goes into it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CORPUS } from "../src/corpus.js";

const NEW = [
  { id: "new_q2_1", transcript: "졸업 전시회를 일주일 앞두고 학교에서 전시 공간 대관이 취소됐다는 연락을 받았습니다 작품 마흔 점에 관람객 이백 명 규모라 장소를 못 구하면 전시를 통째로 접어야 하는 상황이었고 제가 전시 준비 총괄이었습니다 저는 그날 밤부터 근처 갤러리와 카페 열한 곳에 직접 전화를 돌렸고 그중 한 곳에는 평일 저녁 대신 주말 낮에만 쓰겠다고 조건을 바꿔 제안해서 사흘 만에 장소를 확정했습니다 작품 배치도도 새 공간에 맞게 처음부터 다시 그렸고 팀원 여덟 명의 역할도 다시 나눴습니다 결국 예정일 그대로 전시를 열었고 사흘 동안 관람객 이백팔십 명이 다녀갔으며 방명록 설문에서 만족 응답이 구십 퍼센트를 넘었습니다" },
  { id: "new_q2_2", transcript: "저는 지난 방학에 지역 아동센터에서 봉사활동을 했습니다 아이들이랑 시간을 보내면서 이것저것 도와줬습니다 열심히 했고 보람이 있었습니다 센터 선생님도 좋게 봐주신 것 같습니다 끝까지 잘 마무리했습니다" },
  { id: "new_q2_3", transcript: "저희 팀이 해커톤에 나갔는데 이틀을 남기고 백엔드를 맡던 팀원이 개인 사정으로 빠지는 바람에 서버 쪽이 거의 비어 있는 상태였습니다 저는 프론트엔드 담당이었지만 서버까지 제가 맡겠다고 했습니다 먼저 남은 시간 안에 꼭 필요한 기능을 로그인과 게시글 등록 두 가지로 줄이자고 팀원들을 설득했고 이미 만들어진 코드를 읽어서 쓸 수 있는 부분과 새로 짜야 할 부분을 나눴습니다 그리고 밤을 새워서 데이터베이스 구조를 다시 설계하고 나머지 기능을 연결했습니다" },
  { id: "new_q2_4", transcript: "편의점에서 아르바이트를 하면서 유통기한이 지나서 버리는 도시락이 많은 것이 눈에 띄었습니다 그래서 매주 일요일에 요일별 판매량을 직접 세어서 표로 정리하고 점장님께 발주량을 줄이자고 제안했습니다 점장님이 허락해 주셔서 두 달 동안 그 표대로 주문했고 그 결과 한 달 폐기 건수가 마흔두 개에서 열세 개로 줄었습니다" },
];

const answers = [
  ...CORPUS.filter((c) => c.questionId === "q2").map((c) => ({ id: c.id, source: "corpus", transcript: c.transcript })),
  ...NEW.map((n) => ({ ...n, source: "new" })),
];
if (answers.length !== 10) throw new Error(`expected 10 answers, got ${answers.length}`);
if (new Set(answers.map((a) => a.transcript)).size !== 10) throw new Error("duplicate answer text");
const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../experiment/calibration/q2_rating_set.json");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ question: "q2", note: "Phase 7b-1a rating set: 6 corpus + 4 new. No model scores, no intended profile.", answers }, null, 2) + "\n");
console.log(`wrote ${out} (${answers.length} answers; lengths ${answers.map((a) => [...a.transcript].length).join(", ")})`);
