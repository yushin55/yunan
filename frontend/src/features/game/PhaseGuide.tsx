import { BookOpen, Hand } from "lucide-react";
import Sheet from "../../components/Sheet";
import type { Me, Participant, Room } from "../../types/game";
import { PHASE_SHORT } from "./phases";

interface Guide {
  /** Which part of the game this is, e.g. "입장 발표 · 질문 시간". */
  title: string;
  rules: string[];
  /** What I should do right now: depends on my turn and on whether I am a role switcher. */
  todo: string;
}

/**
 * The rules of the step the game is in, and what this student should do now. Only what this
 * student already knows goes in: whether they are a switcher is theirs alone, the card is only theirs.
 */
export function phaseGuide({ room, me, participants }: { room: Room; me: Me; participants: Participant[] }): Guide {
  const switcher = Boolean(me.isSwitcher);
  const name = (uid?: string) => participants.find((p) => p.uid === uid)?.nickname ?? "다음 사람";
  const qa = room.turn?.stage === "qa";
  const askRules = [
    "차례 없이 누구나 말할 수 있어요. 질문은 Z(질문하기), 답변은 X(답변하기)예요.",
    "한 사람이 말하는 동안에는 아무도 마이크를 켤 수 없고, 한 번에 말할 수 있는 시간이 정해져 있어요.",
    "질문과 답변은 한 번에 1점이에요. 질문이 아니거나 주제와 관계없는 말은 점수가 오르지 않아요.",
    "가운데 시계(AI 사회자)를 누르면 모두의 시간이 10초 늘어나요. 한 사람당 한 번만 쓸 수 있어요.",
  ];
  switch (room.phase) {
    case "lobby":
      return {
        title: PHASE_SHORT.lobby,
        rules: [
          "이슈 브리핑과 게임 규칙 영상을 보고 역할을 골라요.",
          "내 진짜 생각과 가장 가까운 역할을 1순위, 그다음을 2순위로 골라요. 내가 고른 순위는 아무도 볼 수 없어요.",
          "모두 고르면 게임이 시작돼요.",
        ],
        todo: me.preferences ? "역할을 다 골랐어요. 친구들이 고를 때까지 기다려요." : "역할 카드를 읽고 1순위와 2순위를 골라요.",
      };
    case "role":
      return {
        title: PHASE_SHORT.role,
        rules: [
          "대부분은 내가 고른 역할 중 하나를 맡아요.",
          "가장 많이 선택된 1순위 역할을 고른 친구 중 일부는 ‘전환자’가 되어 고르지 않은 역할을 맡아요.",
          "내가 전환자인지는 나만 알아요. 화면 위 역할 버튼을 누르면 언제든 내 역할을 다시 볼 수 있어요.",
        ],
        todo: switcher
          ? "나는 전환자예요. 고르지 않은 역할을 맡았어요. 역할 카드의 목표와 걱정을 꼼꼼히 읽고, 들키지 않게 이 역할이 되어 말할 준비를 해요."
          : "내 역할 카드의 목표와 걱정하는 점을 읽어 두고 ‘역할을 확인했어요’를 눌러요.",
      };
    case "statement":
      if (qa)
        return {
          title: `${PHASE_SHORT.statement} · 질문 시간`,
          rules: ["입장 발표가 모두 끝났어요. 발표에 대해 궁금한 점을 묻고 답해요.", ...askRules],
          todo: switcher
            ? "질문을 받으면 맡은 역할의 입장에서 자연스럽게 답해요. 나도 질문을 해서 의심받지 않게 해요."
            : "발표가 어색했던 사람에게 질문해 보세요. 나에게 온 질문에는 X를 누르고 답해요.",
        };
      return {
        title: PHASE_SHORT.statement,
        rules: [
          "자리 순서대로 한 사람씩 내 역할의 입장을 말해요.",
          "내 차례가 오면 말하기 버튼이나 Z를 누르고 말해요. 다 말했으면 한 번 더 눌러 끝내요.",
          "말한 내용은 글로 바뀌어 손에 든 카드에 정리돼요. 입장 발표는 점수가 없어요.",
        ],
        todo:
          room.turn?.uid === me.uid
            ? switcher
              ? "지금 내 차례예요! Z를 누르고 맡은 역할의 입장을 말해요. 역할 카드의 목표와 걱정을 떠올리며 자연스럽게!"
              : "지금 내 차례예요! Z를 누르고 내 역할의 입장을 말해요. 다 말했으면 한 번 더 눌러요."
            : `${name(room.turn?.uid)}님이 발표하는 중이에요. 잘 듣고 역할과 어울리지 않는 말은 메모해 두세요.`,
      };
    case "event":
    case "rebuttal":
      if (room.reading)
        return {
          title: `${PHASE_SHORT.event} · 카드 읽기`,
          rules: [
            "사건 카드가 나왔어요. 모두 읽을 때까지 질문은 열리지 않아요.",
            "전환자의 사건 카드는 물에 젖어서 글씨를 읽을 수 없어요.",
          ],
          todo: switcher
            ? "내 카드는 물에 젖어 읽을 수 없어요. ‘확인했어요’를 누르고, 친구들의 질문과 답변에서 사건을 짐작할 준비를 해요."
            : "사건 카드를 꼼꼼히 읽고 ‘다 읽었어요’를 눌러요.",
        };
      return {
        title: PHASE_SHORT.event,
        rules: [
          "사건을 두고 질문하고 답해요. 전환자는 사건 카드를 읽지 못했어요.",
          ...askRules,
          "질문이 떠오르지 않으면 질문 칸 위의 ‘나의 추천 질문 보기’로 내 역할에 맞는 예시 질문을 볼 수 있어요. 추천 질문을 그대로 하면 포인트가 없고, 내 생각을 더한 질문은 점수를 받아요.",
        ],
        todo: switcher
          ? "사건 내용을 모르는 걸 들키지 않게, 다른 친구들의 질문과 답변에서 사건을 짐작해 대답해요. 너무 구체적인 말은 조심해요."
          : "사건을 두고 질문해 보세요. 사건을 잘 모르는 것처럼 대답하는 사람이 전환자일 수 있어요.",
      };
    case "deduce":
      return {
        title: PHASE_SHORT.deduce,
        rules: [
          "투표 전에 누가 전환자 같은지, 왜 그렇게 생각하는지 자유롭게 말해요.",
          "의견은 Z예요. 의견은 점수가 없지만 발언 횟수에는 들어가요.",
        ],
        todo: switcher
          ? "나를 향한 의심을 자연스럽게 풀어 보세요. 다른 사람이 의심스러웠던 이유를 말해도 좋아요."
          : "지금까지의 발표와 답변을 떠올려 의심되는 사람과 그 이유를 말해요.",
      };
    case "vote": {
      const n = room.settings.switcherCount;
      return {
        title: PHASE_SHORT.vote,
        rules: [
          `전환자라고 생각하는 사람 ${n}명을 골라 투표해요. 나에게는 투표할 수 없어요.`,
          "전환자를 맞히면 1명당 4점이에요.",
          "전환자는 가장 많은 표를 받지 않으면 4점을 받아요.",
        ],
        todo: me.vote?.length
          ? "투표를 마쳤어요. 친구들이 투표할 때까지 기다려요."
          : switcher
            ? "나 말고 전환자 같은 사람을 골라 투표해요. 표가 나에게 몰리지 않으면 4점이에요."
            : "손에 든 카드의 발언을 다시 보고, 전환자 같은 사람을 골라 투표해요.",
      };
    }
    case "reveal":
    case "ended":
      return {
        title: PHASE_SHORT[room.phase],
        rules: ["누가 전환자였는지, 투표 결과와 점수가 공개돼요.", "사건 카드도 이제 모두에게 공개돼요."],
        todo: "결과와 점수표를 확인해요. 수고했어요!",
      };
  }
}

/** The rules card for the step the game is in, opened from the game bar. */
export default function PhaseGuide({ room, me, participants, onClose }: { room: Room; me: Me; participants: Participant[]; onClose: () => void }) {
  const guide = phaseGuide({ room, me, participants });
  return (
    <Sheet title="지금 단계 규칙" onClose={onClose} className="guide-sheet">
      <div className="phase-guide" data-testid="phase-guide">
        <p className="phase-guide-step">
          <BookOpen size={16} aria-hidden /> {guide.title}
        </p>
        <ul className="phase-guide-rules">
          {guide.rules.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        <section className={`phase-guide-todo${me.isSwitcher && room.phase !== "reveal" && room.phase !== "ended" ? " switcher" : ""}`} data-testid="phase-guide-todo">
          <h4>
            <Hand size={16} aria-hidden /> 지금 내가 할 일
          </h4>
          <p>{guide.todo}</p>
        </section>
        {me.isSwitcher && room.phase !== "lobby" && room.phase !== "reveal" && room.phase !== "ended" && <p className="privacy-line">이 카드는 나에게만 보여요.</p>}
      </div>
    </Sheet>
  );
}
