// Consent text (electronic version of POSTECH IRB form 4-1). Shared by the consent screen and by
// scripts/build-consent-pdf.js, which turns the same text into the downloadable copy (consent.pdf).
// After editing the text here, rebuild the PDF: node scripts/build-consent-pdf.js
// Button / error wording of the screen lives in copy.js (consent*).

export const CONSENT = {
  title: "인간대상연구 피험자 동의서",
  version: "v1.0", // stored with every consent (sessions.consent_version); bump it whenever the text changes
  approvalNo: "PIRB-2026-E035", // TODO: dummy until the IRB approval number is issued
  project: "AI 코칭 에이전트의 언어적·비언어적 피드백 전달 방식에 대한 사용자 경험 탐구",
  researcher: {
    name: "조은경", dept: "컴퓨터공학과", rank: "교수", field: "Health and HCI",
    tel: "054-279-2338", email: "eunkyungjo@postech.ac.kr",
    staff: "이지민", staffTel: "010-2350-5701", staffEmail: "leejm21@postech.ac.kr",
  },

  intro: [
    "본 연구는 (AI 코칭 에이전트의 언어적·비언어적 피드백 전달 방식에 대한 사용자 경험 탐구) 에 대한 연구입니다. 귀하는 본 연구에 참여할 것인지 여부를 결정하기 전에, 설명서와 동의서를 신중하게 읽어보셔야 합니다. 이 연구가 왜 수행되며, 무엇을 수행하는지 귀하가 이해하는 것이 중요합니다. 본 연구는 온라인으로 진행되며, 아래 설명을 읽고 참여 여부를 결정해 주시기 바랍니다. 이 연구는 자발적으로 참여 의사를 밝히신 분에 한하여 수행 될 것입니다. 다음 내용을 신중히 읽어보신 후 참여 의사를 밝혀 주시길 바라며, 필요하다면 가족이나 친구들과 의논해 보십시오. 궁금한 점이 있으시면 참여 전에 아래 연락처로 담당 연구원에게 문의하실 수 있습니다.",
    "이 화면 하단의 \"동의합니다\"를 선택하는 것은 귀하가 본 설명문을 읽고 이해했으며, 본 연구에 자발적으로 참여하기를 원한다는 것을 의미합니다.",
  ],

  // Sections: paras = paragraphs; choice = a required either/or choice (rendered as radio buttons) placed after the paragraphs
  // listed before it. Each section is { no, title, blocks: [string | { choice }] }.
  sections: [
    { no: 1, title: "본 연구는 오로지 연구만을 목적으로 수행됩니다.", blocks: [] },
    {
      no: 2, title: "연구의 배경 및 목적", blocks: [
        "이 연구의 목적은 AI 코치가 사용자의 모의 면접 답변에 대해 피드백을 제공하는 상황에서, 코치가 피드백을 전달하는 방식이 사용자의 경험에 어떤 영향을 주는지 알아보는 것입니다.",
        "귀하께서는 화면에 제시되는 AI 코치와 상호작용하며 모의 면접 질문에 답변하고, 그 답변에 대한 피드백을 화면이나 음성으로 받게 됩니다. 본 실험 환경은 컴퓨터를 사용한 대화형 상호작용으로 구성되어 있어 물리적인 위해가 될 만한 요소는 없습니다.",
        "본 연구를 위하여 시스템 사용 데이터를 수집할 수 있습니다. 본 연구의 과제는 음성으로 답변하는 방식이므로 답변 음성이 녹음되며, 음성녹음에 동의하지 않으시면 참여하실 수 없습니다. 수집된 데이터는 모두 익명화 및 암호화하여 관리될 것입니다. 또한 연구목적으로만 사용될 것이며 연구 종료 후 3년간 보관 후 완전 삭제할 것입니다.",
      ],
    },
    {
      no: 3, title: "예상 참여기간 및 본 연구에 참여하는 대략의 전체 피험자 수", blocks: [
        "본 연구에 예상되는 참여시간은 약 30분이며 본 연구에 참여하는 피험자 수는 귀하를 포함하여 약 200명입니다.",
      ],
    },
    {
      no: 4, title: "본 연구에 참여하게 됨으로써 받게 되는 검사 및 절차", blocks: [
        "본 연구에서는 별도의 검사 절차가 존재하지 않습니다. 귀하께서는 개인 노트북 또는 PC로 온라인 실험 화면에 접속하여 설문, 모의 면접 답변, 피드백 확인을 순서대로 진행하며, 언제든 실험을 중단할 수 있습니다.",
      ],
    },
    {
      no: 5, title: "본 연구에 참여함으로써 피험자(피험자가 임부일 경우 태아, 수유부일 경우 영유아)에게 미칠 것으로 예견되는 위험(부작용)이나 불편사항", blocks: [
        "본 실험 환경은 온라인이며 귀하의 개별적인 공간에서 진행됩니다. 귀하께서 실험 중 신체적 및 정신적 위협 또는 불편함을 느끼시면 즉시 실험을 중단할 수 있으며, 연구원의 적절한 조치 후 재개 혹은 실험 참여를 포기하실 수 있습니다.",
      ],
    },
    {
      no: 6, title: "이 연구에 참여함으로써 기대되는 이익", blocks: [
        "참여 사례로 귀하께 1만원의 실험 참가비가 계좌로 지급됩니다.",
        "본 연구를 통해 AI가 사용자에게 피드백을 제공하는 상황에서 말의 내용과 표현 방식이 사용자의 경험을 어떻게 형성하는지에 대한 실증적 근거를 제공할 수 있을 것으로 기대됩니다. 더불어 이를 통해 사용자에게 실제로 도움이 되는 피드백을 설계하는 데 필요한 기초 자료를 마련하고, 향후 대화형 AI 시스템의 설계에도 활용될 수 있을 것입니다.",
      ],
    },
    {
      no: 7, title: "이 연구에 참여하지 않을 때의 불이익", blocks: [
        "본 연구에 참가 여부를 결정하는 것은 귀하에게 달려있습니다. 귀하는 언제든지 연구에 참여하지 않기로 결정할 수 있고 또한 실험 참여를 그만둘 수 있습니다. 귀하가 본 연구에 참여하지 않아도 아무런 불이익을 받지 않습니다. 다만 연구 참여를 철회하는 경우 참여 사례는 시스템에 기록된 참여 시간에 비례하여 지급됩니다. 기술적 오류로 실험이 중단된 경우에는 사례비 전액이 지급됩니다.",
      ],
    },
    {
      no: 8, title: "신분의 비밀보장 및 개인정보 보호(자료의 열람 권한 설정 및 보관, 관리, 폐기, 임상시험 결과 발표 시 피험자의 신원 보호)", blocks: [
        "본 연구를 위하여 실험에 사용되는 시스템의 로그 데이터를 수집합니다. 수집된 데이터는 모두 익명화 및 암호화하여 관리될 것입니다. 음성 녹음은 문자로 변환하고 그 내용을 확인하는 절차가 완료되면 지체 없이 파기하며, 익명화된 문자 변환 결과와 설문 응답, 시스템 로그, 동의 기록은 연구 종료 후 3년간 보관 후 완전 삭제할 것입니다.",
        "답변 음성은 실시간 텍스트 변환을 위해 브라우저(Chrome)의 음성 인식 기능을 통해 Google 서버로 전송됩니다. 답변 텍스트는 AI 코치의 피드백 생성을 위해 OpenAI의 서비스로 전송됩니다. 외부 서비스에는 귀하의 이름이나 참가자 번호 등 식별정보가 전송되지 않습니다.",
        "아래 항목 중 하나를 반드시 선택해 주십시오. 실험 화면을 닫는 방식으로 중단하신 경우에도 여기서 선택하신 내용이 적용됩니다. 참여 후 자료 삭제를 원하시면 아래 연락처로 요청하실 수 있으며, 삭제 요청은 사례비 지급 절차가 완료되어 개인정보가 파기되기 전까지 가능합니다. 개인정보가 파기된 이후에는 자료와 개인을 연결할 수 없어 특정 참가자의 자료를 삭제할 수 없습니다.",
        {
          choice: "withdrawData", name: "p-withdrawData", options: [
            ["use", "참여를 중단하더라도, 그 시점까지 수집된 익명화된 연구 데이터를 사용하는 것에 동의합니다."],
            ["destroy", "참여를 중단하는 경우, 그 시점까지 수집된 연구 데이터를 사용하지 않고 파기해 주기를 원합니다."],
          ],
        },
        "또한 사례비 지급을 위한 행정 절차를 위하여 귀하로부터 개인정보(성명, 연락처, 생년월일, 주소, 신분증 사본, 은행 계좌 정보, 교내 구성원의 경우 소속과 학번, 외부인의 경우 통장 사본과 이메일)를 별도의 양식으로 수집하며, 최대한 비밀 유지가 이루어질 예정입니다. 행정 절차가 완료되면 수집된 개인정보를 모두 파기할 예정입니다. 연구의 결과가 출판될 경우 귀하의 신원은 비밀 상태로 유지될 것입니다.",
      ],
    },
    {
      no: 9, title: "연구와 관련된 손상이 발생하였을 경우 피험자에게 주어질 보상이나 치료방법", blocks: [
        "매우 낮은 확률이나 만약 상해가 발생하면 가능한 방법을 통하여 최선의 치료를 제공하고, 그 금액과 소정의 보상을 드리겠습니다.",
      ],
    },
    {
      no: 10, title: "본 연구를 위해 피험자가 준수해야 하는 사항", blocks: [
        "본 연구에 참여하기 위해 귀하가 준수해야 하는 사항은 다음과 같습니다. 실험 전날 충분한 숙면을 취하시고, 실험 전 음주를 삼가는 등의 일반적인 건강법을 준수하셔야 하며 정해진 실험 일정과 지시에 잘 협조해 주시면 됩니다.",
      ],
    },
    {
      no: 11, title: "본 연구진행 중 본인에게 영향을 줄 수도 있는 새로운 정보를 연구자가 획득 시 그 내용을 통보 받을 수 있습니다.", blocks: [
        {
          choice: "notify", name: "p-notify", options: [
            ["yes", "통보를 원합니다."],
            ["no", "통보를 원치 않습니다."],
          ],
        },
      ],
    },
    {
      no: 12, title: "연구에 대한 추가적인 정보를 얻고자 하거나 연구와 관련이 있는 손상이 발생한 경우에 접촉해야 하는 사람과 연락처", blocks: [
        "본 연구의 참여와 관련하여 문의 및 불만 사항이 있으신 경우에는 언제든지 연구진에게 연락하여 주시기 바랍니다.",
        "<담당연구자 성명 : 이지민, 연락처 010-2350-5701>",
        "※ 만일 어느 때라도 연구대상자로서 귀하의 권리에 대한 질문이 있다면 POSTECH 생명윤리위원회에 연락하십시오. POSTECH 생명윤리위원회 행정간사: Tel 054-279-3667",
      ],
    },
  ],

  confirmTitle: "동의 확인",
  confirmations: [
    "나는 본 연구의 설명문을 읽고 이해하였습니다.",
    "나는 위험과 이득에 관한 설명을 읽었으며, 궁금한 점은 담당 연구원에게 문의할 수 있음을 알고 있습니다.",
    "나는 이 연구에 참여하는 것에 대하여 자발적으로 동의합니다.",
    "나는 이 연구에서 얻어진 나에 대한 정보를 현행 법률과 연구윤리심의위원회 규정이 허용하는 범위 내에서 연구자가 수집하고 처리하는데 동의합니다.",
    "나는 언제라도 이 연구의 참여를 철회할 수 있고 이러한 결정이 나에게 어떠한 해도 되지 않을 것이라는 것을 압니다.",
    "나는 이 동의서를 PDF로 내려받아 보관할 수 있음을 알고 있습니다.",
  ],
  agreeText: "위 내용을 모두 읽고 이해하였으며, 본 연구에 참여하는 것에 동의합니다.",
  agreeRecordNote: "동의 일시는 시스템에 자동 기록됩니다.",
};

// "동의서 v1.0": small label at the top of the screen and in every page header of the PDF; the version is the one stored with the consent
export const consentVersionLabel = (version = CONSENT.version) => `동의서 ${version}`;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The explanation + form text as HTML for the consent screen (the two choices are radio buttons).
// The PDF (lib/consent-pdf.js) is laid out separately but takes every sentence from CONSENT too.
export function consentHtml() {
  const c = CONSENT, r = c.researcher;
  const out = [`<div class="cver">${esc(consentVersionLabel())}</div>`];
  out.push(`<table class="cbasic">
    <tr><th>승인번호</th><td>${esc(c.approvalNo)}</td></tr>
    <tr><th>연구과제명</th><td>${esc(c.project)}</td></tr>
    <tr><th>연구책임자</th><td>${esc(r.name)} (${esc(r.dept)} ${esc(r.rank)}, ${esc(r.field)})<br>
      전화번호: ${esc(r.tel)} · 이메일: ${esc(r.email)}<br>
      실무자 ${esc(r.staff)}: ${esc(r.staffTel)} · ${esc(r.staffEmail)}</td></tr>
  </table>`);
  for (const p of c.intro) out.push(`<p>${esc(p)}</p>`);
  for (const s of c.sections) {
    out.push(`<h3>${s.no}. ${esc(s.title)}</h3>`);
    for (const b of s.blocks) {
      if (typeof b === "string") { out.push(`<p>${esc(b)}</p>`); continue; }
      out.push(`<div class="cchoice" data-choice="${b.choice}"><div class="choices">${b.options.map(([v, t]) =>
        `<label class="choice"><input type="radio" name="${b.name}" value="${v}"> <span>${esc(t)}</span></label>`).join("")}</div></div>`);
    }
  }
  out.push(`<h3>${esc(c.confirmTitle)}</h3><ol>${c.confirmations.map((t) => `<li>${esc(t)}</li>`).join("")}</ol>`);
  return out.join("\n");
}
