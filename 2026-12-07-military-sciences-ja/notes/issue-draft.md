# スキル集への Issue の下書き

[military-sciences-skills](https://github.com/01rabbit/military-sciences-skills) に出す Issue の文面である。まだ投稿していない。[skills-discrepancies.md](skills-discrepancies.md) の項目を、スキルの該当行と原著の該当文をもう一度並べて確かめ、確かめられたものだけを載せた。

- 宛先：https://github.com/01rabbit/military-sciences-skills/issues/new
- 照合したコミット：a02b37c（2026年12月7日の時点で最新）
- 行へのリンクは、このコミットに固定してある。

---

## タイトル

原著との照合で見つかった食い違い（9スキル、34件）

## 本文

README の「誤りを見つけたら Issue で知らせてください」を見て、報告します。

*Handbook of Military Sciences* の日本語抄訳を作る途中で、スキル集（コミット a02b37c）の記述を原著の英文（Springer の EPUB 版）と照合しました。原著と食い違っている箇所が34件見つかりました。

- 照合には AI（Claude）を使いました。各項目は、スキルの該当行と原著の該当文を並べて確かめています。それでも読み違いがありうるので、直す前に原著で確かめてください。
- 章番号はスキル集と同じく、原著の章の通し番号です。原著の位置は節の見出しで示しました。
- 「英日」は英語版（`skills/`）と日本語版（`skills-ja/`）の両方に、「英」「日」はその片方だけに当てはまります。
- 「案」は直し方の一例です。

量が多いので一つにまとめました。スキルごとに分けたほうがよければ、分けて出し直します。

### 1. 内容が原著と違うもの（13件）

- [ ] **第4章　通商破壊**（scarce-capability-operations、英日）
  - スキル：[英 L76](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/scarce-capability-operations/SKILL.md#L76) "it cannot completely stop determined raids on commerce"／[日 L77](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L77)「決死の覚悟で来る通商破壊を完全には防げない」
  - 原著（Sir Julian Corbett and Sea Power）："no degree of superiority protects against sporadic attacks by detached cruisers or raiding squadrons, provided that they are prepared to take a correspondingly high risk and risk their own destruction"。第4章に commerce という語は出てきません。
  - 案：「分遣された巡洋艦や襲撃部隊の散発的な攻撃」

- [ ] **第5章　指揮の三つの形の「弱み」**（scarce-capability-operations、英日）
  - スキル：[英 L52-L56](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/scarce-capability-operations/SKILL.md#L52-L56)／[日 L53-L57](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L53-L57) の表。2行目の "Requires deliberate design of delegated authority"（権限委譲の設計が要る）と、3行目の "Overall coherence breaks down easily"（全体の整合が崩れやすい）
  - 原著（Targeting Terrorists）：弱みを述べているのは中央実行だけです。"centralized execution can also restrict tactical flexibility and is not responsive enough to local conditions"。3つ目については "Decentralized control and execution, the third approach, may be allocated to subordinate commanders for specific periods of time to improve responsiveness" とあるだけです。
  - 案：2行目と3行目の弱みを消すか、原著にない類推だと明記する

- [ ] **第10章　「数十万人」**（scarce-capability-operations、英日）
  - スキル：[英 L22](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/scarce-capability-operations/SKILL.md#L22) "It was born to move armies of hundreds of thousands"／[日 L22](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L22)「もとは数十万人規模の軍を動かすために生まれた」
  - 原著（Introduction）："Operational art emerged in response to military challenges of the mid-nineteenth century. Primarily, these were challenges of scale." 人数は書かれていません。
  - 案：「19世紀半ばの、主に規模の課題に応えて生まれた」

- [ ] **第16章　Quinlivan のクーデタ予防の戦略**（security-function-governance、英日）
  - スキル：[英 L101](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-function-governance/SKILL.md#L101)／[日 L101](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-function-governance/SKILL.md#L101) は四つを挙げています。家族・民族・宗教の忠誠の利用、並行する軍、互いを監視する治安機関、忠誠への報酬です。
  - 原著（Military Coup）："five coup-proofing strategies" です。スキルにないのは "promoting and enhancing military professionalism" です。忠誠への報酬は、五つ目の "committing enough resources to fund not only extra military and security agencies but to offer rewards for loyalty" の一部です。
  - 英語版は副作用を "hurt the readiness and professionalism of the regular forces" としています。原著は "negative effects on these states' military readiness and expertise by diverting funding and delaying modernization of the regular armed forces" です。プロフェッショナリズムを高めることは五つの戦略の一つなので、このままでは矛盾して読めます。
  - 案：五つにする。英語版の副作用は readiness and expertise にする

- [ ] **第20章　「継続意思」**（security-team-leadership、英日）
  - スキル：[英 L116](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-team-leadership/SKILL.md#L116) "good experiences for the family during deployment improve attitudes toward the organization and intentions to stay"／[日 L116](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-team-leadership/SKILL.md#L116)「派遣中の家族の良い経験は、組織への態度と継続意思を高める」
  - 原著（Other Military Family Stressors）："Pluut and Andres (2019) found that positive experiences on behalf of the military family during deployment also enhance service members overall attitudes toward the military organization as well as their willingness to go on additional missions."
  - 案："willingness to go on additional missions"／「次の任務に行く意思」

- [ ] **第22章　Bigo のメビウスの帯**（security-function-governance、英日）
  - スキル：[英 L97](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-function-governance/SKILL.md#L97) "someone walking along it moves between both domains without noticing they have crossed a boundary"／[日 L97](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-function-governance/SKILL.md#L97)「境界を越えたと気づかないまま両方の領域を行き来する」
  - 原著（Summary）："A small creature traveling across this structure will thus move through both domains without ever crossing the boundary between them." 境界を一度も越えずに両方の領域を通る、という比喩です。スキルの説明とは逆になっています。
  - 案："without ever crossing the boundary between them"／「境界を一度も越えないまま、両方の領域を通る」

- [ ] **第31章　3通のメール**（people-and-hybrid-org、英日）
  - スキル：[英 L53](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/people-and-hybrid-org/SKILL.md#L53) "three versions of an email that differed only in the sender's gender"／[日 L53](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/people-and-hybrid-org/SKILL.md#L53)「送り手の性別だけを変えた3種類のメール」
  - 原著（Using BE to Support Military Personnel Policy）："were sent one of three messages (i.e., message from a male sender, a female sender, or a generic message)"
  - 案：「男性の送り手、女性の送り手、性別を示さない一般的なメッセージの3通」

- [ ] **第33章　英雄的な戦士の時代**（security-team-leadership、日）
  - スキル：[日 L58](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-team-leadership/SKILL.md#L58)「第一次大戦までの軍人像は英雄的な戦士だった。その後、技術者としての兵士、管理者としての兵士が加わり」
  - 原著（New Wars, Post-Modern Military, and Constabulary Forces）："In the mass armies of the nineteenth–twentieth century, the image one had of the military professional was that of a heroic fighter. After the Second World War, this image evolved as a result of technological change." 英語版は原著と合っています。
  - 案：「19〜20世紀の大衆軍では、軍人像は英雄的な戦士だった。第二次大戦の後、…」

- [ ] **第41章　米国の世界観と、軍が何でも引き受ける傾向**（security-function-governance、英）
  - スキル：[英 L83](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-function-governance/SKILL.md#L83) "In the US worldview, the planet is full of potential enemies and foes, and the defense budget is correspondingly enormous. The military ends up doing almost everything, from disaster relief to lethal drone operations and digital warfare"
  - 原著：米国の世界観は Economic Issues in Defense and Security 節の話です。軍が何でも引き受ける話は General Managerial Issues in the Armed Forces 節にあります。そこでは米国に限らず、軍の戦略的頂点が脅威を描いて（"hostilization"）予算を得る傾向として書かれています（"When the budget is sizable enough, this infers that the military will do a lot; ... You name it, the military does it"）。日本語版は「敵対化」の流れで書いていて、原著と合っています。
  - 案：日本語版と同じく、敵対化の話として書く

- [ ] **第42章　Bogers と Beeres の2本の文献**（security-resource-economics、英）
  - スキル：[英 L31](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-resource-economics/SKILL.md#L31) "Bogers and Beeres measured how monetary inputs translate into outputs such as deployable troops or explosives found, studying different countries' contributions to the Afghanistan mission."
  - 原著（Discussion）：2本の文献を分けて挙げています。"the publication of Bogers and Beeres (2013) measures the output by studying the contribution of different countries to the Afghanistan Mission" と、"Beeres and Bogers (2012) provide a clear framework to see how inputs ... transform to outputs such as number of deployable units or number of detected explosives" です。日本語版は2012年の枠組みだけを書いていて、原著と合っています。
  - 案：2本を分けて書く

- [ ] **第44章　分化だけでは足りない理由**（people-and-hybrid-org、英日）
  - スキル：[英 L124](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/people-and-hybrid-org/SKILL.md#L124) "Differentiation alone cannot handle situations where people move across units"／[日 L124](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/people-and-hybrid-org/SKILL.md#L124)「分化だけでは、部署をまたいで動く場面に対応できない」
  - 原著（Solutions and Conclusions）："Managing the military in different services works well, but not when modern operations require the combined deployment and use of weapons systems. Hence, differentiation in itself can never be the only solution."
  - 案：「軍種ごとの管理はうまくいくが、兵器システムを組み合わせて使う現代の作戦には対応できない」

- [ ] **第45章　TINA と組織的偽善**（military-sciences-lens、英日）
  - スキル：[英 L177](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/military-sciences-lens/SKILL.md#L177) "Organizational hypocrisy (Brunsson): ... The stock justification is "there is no alternative.""／[日 L177](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/military-sciences-lens/SKILL.md#L177)「組織的偽善（Brunsson）: … 正当化の常套句は「他に選択肢はない」」
  - 原著（Organizational Hypocrisy in Military Policies and Operations）：Brunsson は二つの仕組みを分けています。一つは正当化（justification）で、TINA はその例です。もう一つが組織的偽善で、"which occurs if it is difficult to justify actions; in such situations, the talk is in the opposite direction of what is being done" と説明されています。
  - 案：TINA を正当化の例として、組織的偽善とは別に書く

- [ ] **第49章　デザインのまなざしと三つの問題**（military-sciences-lens と wicked-problem-design、英日）
  - スキル：[lens 英 L206](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/military-sciences-lens/SKILL.md#L206)／[lens 日 L206](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/military-sciences-lens/SKILL.md#L206) "the design gaze surfaced invisible, homeless, and transversal problems"。[wicked 英 L60-L63](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/wicked-problem-design/SKILL.md#L60-L63)／[wicked 日 L60-L63](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/wicked-problem-design/SKILL.md#L60-L63) は三つを、デザインのまなざしが浮かび上がらせた問題として挙げ、transversal を "problems that cut across several units" と定義しています。
  - 原著（Design Teaching at the Royal Danish Defence College）：三つは "three types of organizational challenges that arose when applying design practices specifically in a military setting" です。デザインのまなざしが浮かび上がらせたとするのは、"problems or challenges that had otherwise been rendered homeless or invisible" の二つだけです。transversal の定義は書かれていません。
  - 案：三つを「軍でデザインを使うときに生じた組織上の課題」とする。transversal の定義は原著にないことを明記する

### 2. 因果、主語、確かさの度合いが変わっているもの（8件）

- [ ] **第10章　「戦術化」**（scarce-capability-operations、英。日も一部）
  - スキル：[英 L28](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/scarce-capability-operations/SKILL.md#L28) "The Canadian experience is a warning. New operational-art terminology was applied to describe preexisting tactical actions, a "tactification" of operational art"／[日 L28](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L28)「カナダ軍の批判も参考になる。…「戦術化（tactification）」が起きた」
  - 原著（The Canadian Armed Forces）：カナダの軍人による批判の、二つの類型の一つとして紹介されています。"The second category claims that the introduction of operational art within the CAF has not led to the sequencing of tactical actions to achieve strategic goals, but instead to the "tactification" of operational art concepts"
  - 案：事実としてではなく、「…という批判がある」と書く

- [ ] **第16章　称賛と理解のギャップ**（security-function-governance、日）
  - スキル：[日 L109](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-function-governance/SKILL.md#L109)「最も有害なのは、称賛と理解のギャップである」
  - 原著（Military-Society Relations）："If there is one *potentially* harmful gap, it is the breach between society's admiration for the armed forces and its understanding of it"（potentially の強調は原著）。英語版の "The one potentially harmful gap" は留保を残しています。
  - 案：「害を及ぼしうるギャップがあるとすれば、称賛と理解のギャップである」

- [ ] **第18章　予備役の家族と雇用主**（security-team-leadership、英日）
  - スキル：[英 L100](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-team-leadership/SKILL.md#L100) "Long training periods and deployments created negative attitudes among families and employers and lowered intentions to stay. When families get little support during deployment, reservists leave"／[日 L100](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-team-leadership/SKILL.md#L100)「否定的な態度を生み、継続意思を下げた。派遣中の家族への支援が乏しいと離れていく」
  - 原著（Reservists）："extended training and deployment relate to negative attitudes of reservists' family members and employers"、"related to reservists' less willingness to continue reserve military service"、"UK reservists who judged the military support to their family as being poor when deployed were less inclined to remain in reserve military service"。述べているのは関連と意思で、因果や実際の離脱までは言っていません。
  - 案：「…と関連していた」「続ける意思が低かった」

- [ ] **第34章　倫理的風土の調整効果**（high-stress-team-ops、英日）
  - スキル：[英 L108](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/high-stress-team-ops/SKILL.md#L108) "a climate that emphasizes rules weakened the link between social dominance orientation and unethical behavior"／[日 L108](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/high-stress-team-ops/SKILL.md#L108)「結びつきを弱めた」
  - 原著（Ethical Climate and Culture）："a rules-based ethical climate moderated the relationship between SDO and unethical behaviour. When the climate was perceived to be a strong rules-based climate, Army personnel with a low SDO reported less past unethical behaviour and lower likelihood of engaging in future unethical behaviour." 示されているのは調整効果で、結びつきが弱まったとは書かれていません。
  - 案：「調整した。規則を重んじる風土が強いと感じられているとき、社会的支配志向の低い隊員ほど非倫理的行動の報告が少なかった」

- [ ] **第34章　睡眠不足と倫理的意思決定の四つの要素**（high-stress-team-ops、英日）
  - スキル：[英 L98](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/high-stress-team-ops/SKILL.md#L98) "Sleep deprivation: it impairs all four components of ethical decision making"／[日 L98](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/high-stress-team-ops/SKILL.md#L98)「睡眠不足: 倫理的意思決定の四段階…のすべてを損なう」
  - 原著（Sleep Deprivation）："Fatigue can affect all four components of the ethical decision-making process"。主語は疲労（fatigue）で、can affect という留保が付いています。
  - 案：「疲労は、四つの要素のすべてに影響しうる」

- [ ] **第37章　Lewin の実験の「放任」**（security-team-leadership、英）
  - スキル：[英 L25](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-team-leadership/SKILL.md#L25) "Hostility appeared especially in the move from an authoritarian to a laissez-faire climate."
  - 原著（Behavior-Oriented Theories (Leadership Styles)）："Hostility and aggression especially occurred when there was a transition from autocratic to a freer social climate." 放任型とは特定していません。日本語版の「自由な雰囲気に移るときに」は原著と合っています。
  - 案："to a freer social climate"

- [ ] **第41章　「人口当たり」の死傷者**（security-resource-economics、日）
  - スキル：[日 L23](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-resource-economics/SKILL.md#L23)「人口当たりの死傷者は英国、デンマーク、カナダが米国を上回った」
  - 原著（Economic Issues in Defense and Security）："the relative number of casualties of the UK, Denmark, and Canada exceeded the burden of the USA"。何に対する比かは書かれていません。英語版の "relative casualties" は原著どおりです。
  - 案：「相対的な死傷者数」

- [ ] **第43章　兵站計画の条件**（scarce-capability-operations、英日）
  - スキル：[英 L96](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/scarce-capability-operations/SKILL.md#L96) "Any deployment without a logistics plan is doomed to failure"／[日 L97](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L97)「兵站計画のない展開は失敗が確定する」
  - 原著（Definition and Relevance）："Any deployment without a logistics plan based on maneuver, fires and force protection is doomed to failure (MoD 2019)."
  - 案：「機動、火力、部隊防護に基づく兵站計画のない展開は失敗する」

### 3. 原著の留保が落ちているもの（9件）

意味の向きは同じですが、言い切りになって根拠が強く見えます。

| | 章 | スキル | スキルの記述 | 原著 |
|---|---|---|---|---|
| [ ] | 第2章 | evidence-and-case-inquiry [英 L75](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/evidence-and-case-inquiry/SKILL.md#L75)／[日 L75](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/evidence-and-case-inquiry/SKILL.md#L75) | "change one view and the others change"／「一つの見方が変われば他も変わる」 | "a shift in perception related toward one perspective almost invariably influences and refocuses the lens of the others"（Summary） |
| [ ] | 第10章 | scarce-capability-operations [英 L40](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/scarce-capability-operations/SKILL.md#L40)／[日 L41](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L41) | "The Nordic and Baltic militaries are unsure how far operational art will help"／「どこまで使えるかわからず」 | わからないのは各国軍ではなく著者です。"it is unknown whether they would seek to apply operational art or not. Instead, it is possible that they may have to resort to conducting protracted insurgencies"（The Nordic and Baltic Militaries） |
| [ ] | 第10章 | scarce-capability-operations [日 L41](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/scarce-capability-operations/SKILL.md#L41) | 「相対的な規模に閾値があり」 | "Theoretically, there is likely to be a threshold of relative size"。英語版の "There is likely a threshold" は留保を残しています |
| [ ] | 第20章 | security-team-leadership [英 L114](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-team-leadership/SKILL.md#L114)／[日 L114](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-team-leadership/SKILL.md#L114) | "(adaptation)"、"(the limits of resilience)"／「（慣れ）」「（回復力の限界）」 | "which may indicate an element of resiliency"、"which may signify limitations to this resiliency over time"（Variations in Stress Before, During, and After Deployment） |
| [ ] | 第28章 | evidence-and-case-inquiry [英 L98](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/evidence-and-case-inquiry/SKILL.md#L98)／[日 L98](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/evidence-and-case-inquiry/SKILL.md#L98) | "Outsiders choose topics freely, can criticize"／「外部の研究者は主題を自由に選び、批判でき」 | "It is also generally supposed that those not working for the armed forces are freer to criticize the military."（Does the "Who" and the "For Whom" Matter?） |
| [ ] | 第32章 | people-and-hybrid-org [英 L78](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/people-and-hybrid-org/SKILL.md#L78)／[日 L78](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/people-and-hybrid-org/SKILL.md#L78) | "Overly detailed models do not help answer the question and are computationally heavy"／「詳細すぎるモデルは問いに寄与せず、計算も重くなる」 | "additional detail does not necessarily contribute meaningfully to the research questions; ... too much detail may be computationally prohibitive for larger models"（Modeling Force Structures and Training Systems） |
| [ ] | 第33章 | security-team-leadership [英 L58](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/security-team-leadership/SKILL.md#L58)／[日 L58](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/security-team-leadership/SKILL.md#L58) | "The most successful military leaders are participative"／「最も成功している軍のリーダーは参加型で」 | "The most successful military leaders today seem to engage in participatory leadership (King 2019)."（Managerial Work, Leadership, and Command） |
| [ ] | 第34章 | high-stress-team-ops [英 L107](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/high-stress-team-ops/SKILL.md#L107)／[日 L107](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/high-stress-team-ops/SKILL.md#L107) | "The situation itself invited inhumane behavior"／「状況そのものが非人道的な行動を誘った」 | "Many believe that the Vietnam War was a "relatively unique war in that its distinctive environmental conditions provided many situational inducements to behave in inhumane ways""（Vietnam） |
| [ ] | 第35章 | high-stress-team-ops [英 L35](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/high-stress-team-ops/SKILL.md#L35)／[日 L35](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/high-stress-team-ops/SKILL.md#L35) | "Content that requires higher-order judgment is therefore hard to learn under stress, while basic survival skills become strongly encoded"／「高次の判断を要する内容は学びにくいが、生き延びるための基本技能は記憶に刻まれる」 | 推論として述べています。"one would not expect the person to learn content that requires higher-order cognition, but the person can nevertheless perform and encode content into memory that is relevant for survival. This dissociation can perhaps explain why..."（Captivity Survival Training: Stress Inoculation at Work） |

### 4. 帰属や引用の細部（4件）

- [ ] **第23章　Strange の引用の範囲**（evidence-and-case-inquiry、英日）
  - スキル：[英 L60](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/evidence-and-case-inquiry/SKILL.md#L60) "Because they describe different realities, there is no way to test which is valid (Ch. 23, citing Strange)"／[日 L60](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/evidence-and-case-inquiry/SKILL.md#L60)「どれが正しいかを検証できない（第23章が引くStrange）」
  - 原著（Third IR Debate: The Inter-Paradigm Debate）：Strange の引用は「三台のおもちゃの列車」の比喩までです。検証できないという文 "Moreover, since the three schools of thought described different realities there was no way to test which was valid." は、章の著者の文です。

- [ ] **第23章　Bull の批判の範囲**（evidence-and-case-inquiry、英日、軽微）
  - スキル：[英 L54](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/evidence-and-case-inquiry/SKILL.md#L54)／[日 L54](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/evidence-and-case-inquiry/SKILL.md#L54) は、変数が多すぎること、対象が目の前で変わること、研究される人々が過去の理論に影響されることを、Bull の批判として書いています。
  - 原著（Second IR Debate: Traditional Versus Scientific Methods）：目の前で変わることは Bull の言葉です（"changing before our eyes and slipping between our fingers"）。残りの二つは、伝統主義者一般の見方として書かれています（"Traditionalists approach such questions with ..."、"Traditionalists emphasize that they study subjects ..."）。Bull も伝統主義者なので、趣旨は外れていません。

- [ ] **第31章　SNS の募集試験の実施者**（people-and-hybrid-org、英日）
  - スキル：[英 L41](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/people-and-hybrid-org/SKILL.md#L41) "in a Canadian Armed Forces social media recruiting trial"／[日 L41](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/people-and-hybrid-org/SKILL.md#L41)「カナダ軍の SNS 募集試験では」
  - 原著（Early BE Teams in Government）："An example of the Privy Council Office Innovation Hub's work is its social media study aimed at encouraging recruitment of women into the Canadian Armed Forces (CAF), undertaken in concert with the Department of National Defence." 試験は枢密院事務局のイノベーション・ハブが国防省と行ったもので、政府の行動経済学チームの例として出てきます。

- [ ] **第32章　"silver bullet"**（people-and-hybrid-org、英日）
  - スキル：[英 L79](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills/people-and-hybrid-org/SKILL.md#L79) "Treating new tools as a "silver bullet.""／[日 L79](https://github.com/01rabbit/military-sciences-skills/blob/a02b37c/skills-ja/people-and-hybrid-org/SKILL.md#L79)「銀の弾丸」
  - 原著（Summary）の語は "magic bullets" です（"Novel tools are not "magic bullets" that obviate the need for collaborative approaches to problem-solving..."）。引用符を付けるなら、原著の語にするのがよいと思います。

---

照合した原著：Sookermany, A. M. (ed.) *Handbook of Military Sciences*. Springer Nature Switzerland, 2026. https://doi.org/10.1007/978-3-030-27279-1 （EPUB 版）
