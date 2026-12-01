"""Points: one for each question (words that really ask something about the game, not just the button) and each answer
that reaches the shared record (a question that just asks one of the suggested questions earns none), then, at the reveal,
points for the reasoning. Everyone who named a switcher gets `guess` points for each switcher they
named; a switcher who did not get the most votes gets `hide` points. Points are public table
information on the participant (`points` and its parts in `score`), never in the private documents."""
from app.repositories.topics import load_game_config


def speech_points(kind):
    return load_game_config()["speechPoints"].get(kind, 0)


def vote_points(reveal: dict) -> list[dict]:
    """What the vote earned each person. A switcher tied for the most votes did get the most votes."""
    config = load_game_config()["votePoints"]
    switchers = {s["uid"] for s in reveal["switchers"]}
    named = set(reveal["topVoted"]) | set(reveal["tiedUids"])
    return [
        {"uid": b["uid"], "guess": b["correct"] * config["guess"], "hide": config["hide"] if b["uid"] in switchers and b["uid"] not in named else 0}
        for b in reveal["ballots"]
    ]


def recount_points(state):
    """Every time someone speaks (one press of the microphone, or one statement turn) and what they said
    reaches the shared record, they earn that kind's points. Recognition cuts one long answer into
    several lines, so lines are counted per turn, not one by one. A line held back by the expression
    check earns nothing until the teacher publishes it; a line the teacher deletes takes its points back.
    From the reveal on, the vote's points are added."""
    turns = {}
    asked = set()
    hinted = set()
    for line in state["rounds"].get("transcript", []):
        turns.setdefault((line["uid"], line["turn"]), line["kind"])
        if line.get("asked", True):  # Lines from before questions were checked count as asked.
            asked.add((line["uid"], line["turn"]))
        if line.get("hinted"):
            hinted.add((line["uid"], line["turn"]))
    scores = {uid: {"question": 0, "answer": 0, "guess": 0, "hide": 0} for uid in state["participants"]}
    spoke = {uid: 0 for uid in state["participants"]}
    for key, kind in turns.items():
        uid = key[0]
        if uid in scores:
            spoke[uid] += 1
            if kind == "answer" or (kind == "question" and key in asked and key not in hinted):
                scores[uid][kind] += speech_points(kind)
    for row in (state["rounds"].get("reveal") or {}).get("points", []):
        if row["uid"] in scores:
            scores[row["uid"]].update(guess=row["guess"], hide=row["hide"])
    for uid, score in scores.items():
        state["participants"][uid].update(score=score, points=sum(score.values()), spoke=spoke[uid])
