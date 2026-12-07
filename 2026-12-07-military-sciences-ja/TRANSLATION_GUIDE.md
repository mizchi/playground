# 翻訳の決まり

『Handbook of Military Sciences』の日本語抄訳を作るときの約束ごとをまとめる。各章は複数の訳者（エージェント）が並行して訳すため、文体と訳語をここにそろえる。

## 何を作るか

- 各章の**抄訳**を作る。全訳ではないが、要約の箇条書きでもない。原著の論の流れ、主な概念、事例、数値を残し、段落で読み進められる読み物にする。
- 分量の目安は、原著の本文の語数 × 0.7〜0.9 字（例：8,000 語の章なら 5,600〜7,200 字）。短い章でも 3,500 字は下回らない。
- 原著の節の順序に従う。節の見出しは訳して付ける。小さな節はまとめてよい。
- 訳は必ず原著の英文から起こす。スキル集（military-sciences-skills）の要約から訳さない。スキル集は訳語と「セキュリティ実務への手がかり」の材料にだけ使う。

## 章ファイルの形

```markdown
# 第3章 軍事作戦

- 原題：Military Operations
- 著者：Harald Høiback（ノルウェー軍博物館、オスロ）
- 原典：https://doi.org/10.1007/978-3-030-27279-1_15 （© The Author(s) 2026、CC BY 4.0）

> **この章のあらまし**　原著の Abstract を踏まえて、この章が何を論じ、どこへ行き着くかを3〜5文で書く。

## 〈節の見出し〉

本文……

## この章の要点

- 4〜6項目。原著が言っていることだけを書く。

## セキュリティ実務への手がかり（類推）

この節は原著の内容ではなく、訳者がセキュリティ実務（SOC、CSIRT、脅威インテリジェンス、セキュリティ組織の運営など）に当てはめた類推である。

- 2〜4項目。関連するスキルがあれば名前を添える（例：→ `scarce-capability-operations`）。
```

- 章題は `scripts/chapters.json` の `title_ja` をそのまま使う。
- 著者の所属は日本語に訳す（例：Netherlands Defence Academy → オランダ国防大学校）。
- 「あらまし」「要点」「手がかり」の3つは必ず置く。見出しの文字もこのとおりにする（`scripts/check.py` が確かめる）。
- Abstract、Keywords、Introduction の見出しは立てない。Abstract は「あらまし」に、Introduction は最初の本文に吸収する。
- 原著の Summary や Conclusion の節は、訳して本文の最後の節として残してよい。「要点」と重なりすぎないようにする。

## 文体

- である調。一文を短くする（目安60字以内）。
- 翻訳調を避ける。「〜することが可能である」「〜において」「〜に関して」の多用、無生物主語の直訳、長い連体修飾をほどく。
- 段落で論を運ぶ。箇条書きは、原著が列挙しているところと「要点」「手がかり」だけに使う。
- カタカナ語を増やさない。定着した語（リーダーシップ、レジリエンス、インテリジェンスなど）はそのまま使う。
- 強調（太字）は、章の中心になる概念の初出などに控えめに使う。

## 正確さ

- 原著にないことを書かない。読者のための補足は〔訳注：…〕として短く入れる。
- 数値、年、割合、人数、期間は原著どおりにアラビア数字で書く。「38,000」を「3万8000」に直さない。割合は「%」を使う。
- 引用は「」で訳し、誰の言葉かを明記する。
- 原著が留保を付けている主張（「〜と論じる者もいる」「〜の可能性がある」）は、留保ごと訳す。断定に強めない。
- 著者の主張と、著者が紹介している他の研究者の主張を混ぜない。「著者は〜と論じる」「Smeets によれば〜」のように主語を明らかにする。

## 人名・組織名・文献

- 広く知られた人物は慣用のカタカナで書き、初出で原綴を添える。例：クラウゼヴィッツ（Carl von Clausewitz）、ジョミニ、マハン、コーベット、ドゥーエ、リデル・ハート、ハンティントン（Samuel P. Huntington）、ジャノウィッツ（Morris Janowitz）、モスコス、スヴェーチン、ボイド、ワーデン。
- それ以外の研究者は、原綴のまま書く（例：Smeets は〜）。誤った読みを当てないため。
- 本文中の文献参照（著者 年）は原則として省く。議論の主語として出てくる研究者の名前は残す。参考文献リストは収録しない（原典の各章を参照）。
- 組織、作戦、文書に定訳があれば定訳を使い、初出で略語を添える（例：北大西洋条約機構（NATO）、国際連合マリ多元統合安定化ミッション（MINUSMA））。二度目からは略語でよい。
- 書名・論文名は『』（書籍）と「」（論文）で、原題を添える。

## 図表

- 図は収録しない。論旨に必要な図は、原著の図の説明文（alt テキスト）を手がかりに本文で言葉にし、「（原著の図2）」のように添える。
- 表は、論旨に必要なら日本語の表に組み直してよい。短くし、出典の表番号を添える。

## 訳語表

初出で原語を括弧に添える（例：作戦術（operational art））。表にない語は訳者が決め、作業報告に書き出す。

### 分野と方法

| 原語 | 訳語 |
|---|---|
| military sciences | 軍事科学 |
| war studies / strategic studies / defense studies / security studies / peace studies | 戦争研究／戦略研究／防衛研究／安全保障研究／平和研究 |
| ontology / epistemology / methodology | 存在論／認識論／方法論 |
| positivism / interpretivism / pragmatism | 実証主義／解釈主義／プラグマティズム |
| transdisciplinary / interdisciplinary / multidisciplinary | 超学際的／学際的／多分野的 |
| transversal | 横断的（transversal） |
| natural sciences / social sciences / humanities | 自然科学／社会科学／人文学 |
| practitioner | 実務家 |
| professional military education (PME) | 専門職軍事教育（PME） |

### 作戦と戦略

| 原語 | 訳語 |
|---|---|
| operational art | 作戦術 |
| operational level (of war / of command) | 作戦レベル |
| tactics / strategy / grand strategy | 戦術／戦略／大戦略 |
| campaign | 戦役（文脈により「作戦」） |
| center of gravity | 重心 |
| culminating point | 攻勢終末点 |
| end state | 最終状態（エンドステート） |
| mission command / Auftragstaktik | 任務指揮／訓令戦術 |
| command and control (C2) | 指揮統制（C2） |
| centralized control, decentralized execution | 中央統制・分散実行 |
| joint / combined / coalition | 統合／連合（多国籍）／有志連合 |
| maneuver warfare / attrition | 機動戦／消耗戦 |
| doctrine | ドクトリン |
| friction / fog of war | 摩擦／戦場の霧 |
| sea power / command of the sea / sea control / sea denial | シーパワー／制海／海上管制／海上拒否 |
| air power / air superiority | 航空戦力／航空優勢 |
| close air support / air interdiction / strategic attack | 近接航空支援／航空阻止／戦略攻撃 |
| precision-guided munitions (PGM) | 精密誘導兵器（PGM） |
| coercion / compellence / deterrence | 強制／強要／抑止 |
| escalation | エスカレーション |
| cyber operations / offensive cyber operations | サイバー作戦／攻勢的サイバー作戦 |
| intelligence / intelligence cycle | インテリジェンス／インテリジェンス・サイクル |
| irregular warfare / insurgency / counterinsurgency (COIN) | 非正規戦／反乱／対反乱（COIN） |
| hybrid warfare | ハイブリッド戦 |
| revolution in military affairs (RMA) | 軍事における革命（RMA） |
| effects-based operations (EBO) | 効果に基づく作戦（EBO） |
| network-centric warfare | ネットワーク中心の戦い |
| small militaries / small states | 小規模な軍／小国 |

### 軍事史と社会

| 原語 | 訳語 |
|---|---|
| military history / "new" military history / war and society | 軍事史／「新しい」軍事史／戦争と社会 |
| collective identity / collective memory | 集団的アイデンティティ／集合的記憶 |
| civil-military relations | 政軍関係 |
| civilian control / objective control / subjective control | 文民統制／客観的文民統制／主観的文民統制 |
| military profession / professionalism | 軍事専門職／プロフェッショナリズム |
| all-volunteer force / conscription | 志願制の軍／徴兵制 |
| reservists / veterans | 予備役／退役軍人 |
| military families | 軍人家族 |
| greedy institution | 貪欲な組織（greedy institution） |
| popular culture | 大衆文化 |
| domestic security / gendarmerie | 国内の安全保障（国内治安）／ジャンダルムリ（憲兵隊型の警察組織） |
| institutional / occupational model | 制度モデル／職業モデル |

### 国際関係論

| 原語 | 訳語 |
|---|---|
| realism / liberalism / social constructivism / poststructuralism | 現実主義／自由主義／社会構成主義／ポスト構造主義 |
| balance of power / security dilemma / anarchy | 勢力均衡／安全保障のジレンマ／アナーキー |
| democratic peace | 民主的平和 |
| norms / identity / strategic culture | 規範／アイデンティティ／戦略文化 |
| discourse / securitization | 言説／安全保障化 |

### 行動科学とリーダーシップ

| 原語 | 訳語 |
|---|---|
| military behavioral sciences | 軍事行動科学 |
| military psychology / anthropology / sociology of the military | 軍事心理学／軍の人類学／軍事社会学 |
| behavioral economics / nudge | 行動経済学／ナッジ |
| workforce analytics | 人員データ分析（workforce analytics） |
| cohesion / social cohesion / task cohesion | 結束（まとまり）／社会的結束／任務的結束 |
| moral injury | モラル・インジャリー（道徳的負傷） |
| moral disengagement | 道徳的離脱 |
| ethical behavior / ethical climate | 倫理的行動／倫理風土 |
| resilience | レジリエンス |
| stress / stressor / coping | ストレス／ストレッサー／対処（コーピング） |
| leadership / leader development | リーダーシップ／リーダー育成 |
| transformational / transactional leadership | 変革型／交換型リーダーシップ |
| character strengths / virtues / positive psychology | 人格的強み／美徳／ポジティブ心理学 |

### 管理・経済・兵站

| 原語 | 訳語 |
|---|---|
| defense economics / military expenditure | 防衛経済学／国防費 |
| burden sharing / free riding | 負担分担／ただ乗り |
| logistics / sustainment / supply chain | 兵站／継戦（維持）／サプライチェーン |
| hybrid organizing | 混成組織化（hybrid organizing） |
| rationality / bounded rationality | 合理性／限定合理性 |
| human resource management (HRM) / recruitment / retention | 人的資源管理（HRM）／募集／定着 |
| effectiveness / efficiency | 有効性／効率 |
| total defence | 総合防衛（total defence） |

### ミリタリーデザイン

| 原語 | 訳語 |
|---|---|
| military design / design thinking | ミリタリーデザイン／デザイン思考 |
| systemic operational design (SOD) | システミック・オペレーショナル・デザイン（SOD） |
| wicked problem / tame problem | 厄介な問題（wicked problem）／飼いならされた問題 |
| framing / reframing / problematization | 枠組み（フレーミング）／枠組みの組み直し（リフレーミング）／問題化 |
| sensemaking | センスメイキング |
| complexity / complex adaptive system | 複雑性／複雑適応系 |
| reflective practice | 省察的実践 |

## セキュリティ実務への手がかり（類推）の書き方

- 原著の内容とは切り分けて、章末の専用の節にだけ書く。本文には混ぜない。
- 材料は二つある。一つはこの章の内容、もう一つはスキル集 military-sciences-skills のうち、この章を引いているスキル（`docs/coverage.md` を参照）である。スキルが章から引き出した当てはめを確かめ、章の内容と食い違わないものを使う。
- スキルの記述が原著と食い違っていたら、使わずに作業報告に書く。
- 軍事作戦や攻撃の手順を書かない。組織、分析、意思決定、人の扱いの観点にとどめる。
