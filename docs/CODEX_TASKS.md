# 交接：1.2.0 模擬測試後要做的修正

寫給接手的 coding agent（Codex）。2026-11-27 整理。

## 背景

20 位模擬使用者（15 位一般、5 位惡意／暴力）實際操作 1.2.0，回報 115 筆，合併成 69 條；其中 59 條由獨立複核員逐條重現：41 條成立、9 條要取捨、6 條是原本的設計、2 條重現不出來、1 條是模擬環境造成。取捨的部分維護者已經決定，都寫在下面的工作包裡。

- 每一條的描述：`docs/qa/2026-11-sim-test/triage.json`（id、標題、重現步驟、預期、實際、回報者）。
- 每一條的複核結果：`docs/qa/2026-11-sim-test/verified.json`（verdict、root_cause 指到檔案與行號、fix 建議、risk）。行號可能差幾行，動手前自己讀程式確認根因；建議不對就照正確的做，並在 PR 說明寫出來。
- 15 位一般使用者的平均分數（`ratings.json`）：完成度 3.13／5、好不好用 3.07／5、信任度 3.33／5、推薦意願 5.8／10。

## 規則

- 先讀 `CLAUDE.md`，那份的規則一律適用。
- 每個行為改動都要有測試，測試要能在修正前失敗、修正後通過。
- 補助資料改 `research/` 再跑 `npm run data:build`，不要手改 `src/data/*.json`。新增或改動的數字、日期要有官方來源；查不到就放 `unverified_fields`，不要估。
- 文案繁體中文、白話，不用抽象形容詞與副詞，用具體名詞、動詞、數字。
- 不要動 `android/*.jks`、`android/keystore.properties`。不要順手重構。
- 在分支 `claude/hao-suan-hao-ti-android-piu09g`（PR #7）上做，或另開分支對 `main` 發 PR。

## 已經做完，不用重做

- 套件升級：Capacitor 8.2.0 → 8.6.2（修 critical 公告 GHSA-rvm3-566m-v7fv）、Next 16.2.6 → 16.4.6。`npm audit --omit=dev` 的 critical 由 5 筆降到 0。lint、typecheck、412 個測試通過。還沒跑 `npx cap sync android`，也還沒重出 AAB。
- `.github/workflows/ios-build.yml` 與 `docs/IOS.md`：GitHub macOS 建置機已實際建出 iOS 模擬器版。
- `docs/PLAY_RELEASE.md`：服務帳戶步驟、交易商狀態聲明。

## 工作包

工作包 1～4 的檔案互不重疊，可以分開做。工作包 5 要等工作包 1 做完（會用到它新增的資料欄位）。

### 工作包 1：試算問卷、資格引擎、結果頁

可以改的檔案：src/lib/subsidy/types.ts、profile.ts、eligibility.ts、results.ts 與 src/lib/subsidy/__tests__/ 裡對應的測試；src/components/subsidy/CheckWizard.tsx、CheckResults.tsx、ProfileMatch.tsx；scripts/subsidy/build-data.mjs 與它的測試；research/README.md；research/overrides.json（只加下面第 1、3 點需要的欄位）

1.（scope-1、scope-2）問卷第 6 題（身分）加兩個選項：「原住民」「農保或漁會甲類會員」。Profile 加 isIndigenous、isFarmer（boolean | null，沒答是 null；舊資料沒有這兩欄要當 null，sanitize 要處理）。資料條件加結構化欄位 conditions.identity_any（陣列，值只能是 "indigenous"、"farmer"）：使用者答「是」→ matched（文字「原住民」／「農保或漁會甲類會員」）；答「不是」→ 不符合；沒答 → 維持現在 special_identity 的行為（收進「另有 N 項」）。conditions.lower_age_for 的原住民較低年齡門檻：isIndigenous 為 true 時要套用（先讀現在怎麼實作）。build-data.mjs 驗證 identity_any 的值。在 research/overrides.json 替這些項目加 identity_any（各附 _why，日期 2026-11-27）：資料裡 special_identity 寫原住民的項目標 indigenous；老農津貼（elderly-farmer-allowance）標 farmer；其他明確限農民或漁民的也標。加完跑 npm run data:build（這一包可以跑）確認通過。結果頁「你的條件」那排要顯示這兩個新條件，修改條件也要能改。
2.（engine-3）月收入偏高的人不要把中央租金補貼放進「先處理」。做法：資料加選填 conditions.pick_income_cap（數字，本人月收入超過它就不挑進先處理），results.ts 的 canPick 讀它；被擋下時該列仍是「要再確認」，原因句後面加一句「你填的月收入超過單人門檻，家裡有其他沒收入的人才可能符合」。數字從該項目資料裡已有的門檻表取最高的每人每月平均所得上限，寫進 overrides.json 並在 _why 寫出數字出自資料的哪一段；資料裡找不到明確數字就不要自己估，改成不加這個欄位並在回報寫明。
3.（copy-3）結果頁「要再確認」的原因句：資料加選填 check_hint（40 字以內），results.ts 的 reasonLine 在 check 狀態優先用它。build-data.mjs 驗證長度。先替居住分類裡原因句完全相同的那幾項各寫一句（內容只能取自該項資料既有的 eligibility、amount、pitfalls 文字，不可以新增事實）。
4.（engine-4、scope-4）問卷文案：收入題標明只填本人（標題、提示、欄位標籤都改，提示寫「只填你本人的稅前月收入，不含配偶與家人。要看全家所得的補助會請你自己核對。」）。縣市題加提示「填戶籍所在的縣市。租金補貼看租屋處的縣市，兩地不同可以各試一次。」
5.（ui-1）年齡快選按鈕改成 20、25、30、35、40、45、55、65、70、75、80、85。
6.（ui-2）問卷填到一半離開或重新整理後，回來要接著填：把草稿（已答的內容與第幾題）存到另一個 key（haoti.profileDraft.v1，用和 profile 相同的儲存方式），每次作答後寫入；沒有正式的條件時才還原草稿；超過 24 小時的草稿丟掉；看結果或重填時清掉。不可以寫進 haoti.profile.v1。
7.（a11y-1、a11y-3）問卷的無障礙：每組選項用 role="group" 加 aria-labelledby 綁到題目文字（「有／沒有」那幾組尤其要）；換題後把焦點移到新題目的標題（標題 tabIndex=-1，不要在第一次載入時搶焦點，focus 時 preventScroll）；進度文字加 aria-live="polite"；從問卷進結果頁時把焦點移到結果頁標題。
8.（robust-1 的後半）profile.ts 的 sanitize：city 只接受縣市清單裡的值，其餘字串欄位限長度，數字欄位限合理範圍（年齡 0～120、月收入 0～1 億）。
9.（data-6）eligibility.ts 裡「資料只整理了…；X 是否辦理要問當地政府」那句，改成寫明去問縣市政府社會處（局）或戶籍地的鄉鎮市區公所。
10. research/README.md 補 identity_any、pick_income_cap、check_hint 的寫法；CLAUDE.md 不要動。

### 工作包 2：提醒、.ics、提醒面板

可以改的檔案：src/lib/reminders/**（含測試）、src/components/reminders/**、src/app/reminders/**、src/components/subsidy/DeadlineCard.tsx、src/lib/subsidy/reminderPreset.ts（含測試）、src/app/more/page.tsx

1.（reminders-1）.ics 的鬧鈴要和畫面寫的「早上 9 點」一致：全日事件的 VALARM 改成提前 n 天的 09:00（n 大於 0 用 TRIGGER:-P{n-1}DT15H，當天用 TRIGGER:PT9H），同步改測試。
2.（robust-5）.ics 注入：icsEscape 要處理單獨的 CR；URL 行只在網址不含空白與控制字元時輸出；store 的 normalizeUrl 拒絕含空白或控制字元的網址。補測試（含 CRLF 的名稱與網址不會多出欄位）。
3.（reminders-2）有「購買期限」這類 deadline.extra_lines 的項目（例如家電汰舊換新）：加入提醒面板要顯示那些期限，提醒卡與通知本文也要帶到，讓人不會以為只要記送件日。照複核員建議的最小做法（DeadlineCard 把 extra_lines 組成 note 傳下去）。
4.（reminders-3）自己挑辦理日的提醒（日期欄預設空白，這是故意的，不要改成有預設）：日期欄上方加兩顆按鈕「一週後」「下個月 1 號」，點了就填入日期。沒選日期按確認時的錯誤訊息要夠明顯（維持 role="alert"，並把焦點移到日期欄）。
5.（reminders-5）提醒頁那段「超過 3 個月沒開 app…」的說明移到清單後面，收進 details，summary 寫「提醒沒響？」，內文改白話：「超過 3 個月沒打開好耶，Android 可能停掉它的背景通知。到手機的設定 → 應用程式 → 好耶，關掉『未使用時暫停應用程式活動』。」
6.（reminders-6）文案與實際一致：預設的提前天數實際是多少就寫多少（src/app/more/page.tsx、提醒頁說明與空狀態）；提醒卡的來源標籤「補助」改成「官方期限」。
7.（reminders-8）.ics 按鈕文字改「加到行事曆（.ics）」，網頁版說明加一句「下載後點開檔案，手機會問要加到哪個行事曆。」
8.（ui-5）提醒名稱很長（連續英數字）時不可以撐破版面：顯示名稱的地方加斷行。
9.（a11y-2、a11y-5）加入提醒面板：打開時焦點移進面板、Tab 在面板內循環、關閉後焦點回到原本的按鈕；遮罩不要是可聚焦且同名的「關閉」按鈕（保留點遮罩關閉的行為）。提醒卡的「前往」「刪除」按鈕的無障礙名稱要帶提醒名稱。Android 返回鍵關面板的行為（useBackHandler）不能壞。
10.（data-5）DeadlineCard：下一期還沒開放受理的項目（例如學貸），不要顯示「剩 N 天截止」，改顯示開始日（用 deadline 已經算好的 label），第二行再寫截止日。

### 工作包 3：計算機

可以改的檔案：src/lib/calculators/**（含測試）、src/app/finance/**、src/app/life/**、src/app/math/**、src/app/convert/**、src/app/renovation/**、src/components/calculators/**（如果有）

1.（calc-1）任何計算機都不可以顯示 NaN、Infinity、∞、「非數值」、「-0」。做一個共用的金額與數字格式化函式（放 src/lib/calculators/ 底下，附測試）：不是有限數就回「數字太大，算不出來」，負零當 0。各計算機改用它。輸入加合理上限（金額 1 兆、年數 100、利率 100% 之類，依欄位意義訂），超過時不算。
2.（calc-4）輸入不在可計算範圍時，結果區不可以整塊消失而沒有說明：顯示一句 role="alert" 的提示，寫出可以輸入的範圍（範圍和驗證條件用同一組常數）。欄位全空時不用提示。先做有上下限的計算機（加班費、勞健保、房貸、複利、定存、所得稅），其餘用同一個元件順手套上。
3.（calc-2、calc-5）所得稅計算機：把「只算薪資所得與標準扣除額，沒有算幼兒學前、長期照顧等特別扣除額；有這些扣除額的人，實際稅額會比這裡低」這句放到結果數字的正下方。不要新增扣除額欄位。
4.（calc-6）勞健保計算機：說明改成「這裡只算公司受僱員工自己負擔的部分。雇主本人、職業工會會員、自營作業者的負擔比例不同，請看勞保局與健保署的負擔金額表。」刪掉「雇主…自付金額和這裡相同」這類不成立的句子。
5.（scope-8）面積換算加「甲」「分」兩個單位：1 甲 = 2,934 坪 = 9,699.17 平方公尺，1 分 = 0.1 甲。換算常數的來源寫在檔案開頭的註解（內政部地政司的土地面積單位換算；你有網路工具，查得到官方網址就附上，查不到就寫「未附網址」）。補測試。
- 不要做：重新整理後保留計算機輸入（calc-3，決定不做）。

### 工作包 4：遠端資料防護、頁面文案、列表無障礙

可以改的檔案：src/lib/subsidy/remote.ts（含測試）、src/lib/subsidy/data.ts（含測試）、src/components/subsidy/LiveUpdateNotice.tsx、SubsidyCard.tsx、SubsidyBrowser.tsx；src/app/page.tsx、src/app/about/page.tsx、src/app/privacy/page.tsx、src/app/subsidy/page.tsx、src/app/subsidy/[id]/page.tsx、src/app/subsidy/check/page.tsx；src/app/globals.css、src/components/layout/Header.tsx；store/listing.md 裡和隱私權政策重複的文字（如果有）

1.（robust-1 的前半、robust-2）遠端資料檔要先驗過才用：isDataset 要求每個項目是物件、id 是字串、amount 與 deadline 是物件且必要欄位型別正確、official_url 是 https 網址；任何一項不合格就整份丟棄，用內建資料；已經存進快取的壞資料下次讀到也要被擋下並清掉。連結一律經過協定檢查（只允許 https）才放進 href，不合格就不顯示連結。補測試：欄位為 null、items 不是陣列、javascript: 與 data: 網址、超長字串。
2.（robust-3 的前半）上次檢查時間如果在未來（手機時鐘被調過）或不是數字，當成沒有紀錄，照常檢查更新。
3.（robust-6）隱私權政策照實際行為改：存的是縣市、年齡與每月收入的填寫數字、租屋與家庭狀況等（不是區間）；補「網站版存在瀏覽器裡，清除瀏覽器資料或換瀏覽器就會消失」；補「用傳輸線或 Wi-Fi 直接換手機時，Android 可能把這個 app 的資料一起搬到新手機，過程不經過我們」；更新最後更新日期為 2026-11-27。不要改程式去配合政策。
4.（data-1）項目數口徑統一成「進行中的項目數」：首頁、補助列表、關於頁、項目頁用同一個數字來源；補助列表標題寫「N 個進行中的項目（另有 M 項已結束）」，M 用算的，不寫死。
5.（data-9）項目頁底部「相關補助」的挑法：同主題內先挑 related_calculator 相同的、再挑主管機關相同的、再挑期限月份相同的，最後才照資料順序。
6.（a11y-4、a11y-5 的一部分）補助列表的卡片：整張仍可點，但連結的無障礙名稱只用項目名稱（aria-labelledby 指到標題），說明與期限用 aria-describedby。列表上方的「N 項」加 role="status"。
7.（ui-3）標題不要在最後一個字前斷行：資格試算頁與其他頁的 h1 加 text-balance。項目頁的摘要超過 200 字時先顯示前面一段，附「展開」按鈕（展開後顯示全文，按鈕要有 aria-expanded）。
8.（ui-4）手機橫放（視窗高度 500px 以下）時，頂欄不要固定在上面，底部分頁列縮矮（只留圖示，文字給報讀器）。底部 5 個分頁都要還在。
9.（copy-5）首頁與關於頁寫「不接廣告」的地方改成「沒有第三方廣告」。
10.（data-7 的顯示端）項目頁「資料來源與核對」顯示 verification_summary 的地方不用改；資料端由別人處理。

### 工作包 5：補助資料（在工作包 1 之後）

可以改的檔案：`research/**`、`scripts/subsidy/build-data.mjs`（只加第 10 點的檢查）。改完跑 `npm run data:build` 與 `npm test`。

1.（engine-1）`labor-insurance-old-age-pension-age` 加 `conditions.also_requires`：「曾加保勞保，且已離職退保」。不要用 `has_labor_insurance: true`：領老年給付要先退保。
2.（engine-2）「未滿 2 歲」的整歲上限是 1：`childcare-allowance-0-2` 的 `child_age_max` 改 1；`toddler-care-subsidy-0-2`（續托到未滿 3 歲）改 2；`parental-leave-allowance`（子女滿 3 歲前）改 2。其他寫「未滿 N 歲」的項目一起檢查。
3.（engine-5）`youth-safe-home-loan-3` 標 `needs_purchase: true`（要先買房）。公益出租人的稅賦優惠那一項加 `special_identity`：「出租住宅的房東」。
4.（engine-6）`national-pension-premium-bimonthly-deadline` 加 `min_age: 25`、`max_age: 64`。
5.（data-2）`income-tax-filing-2026`：期限已經滾到 2027/5/31，內容卻還是 114 年度的數字。改成「116 年 5 月申報 115 年度所得」，數字用 `src/lib/calculators/income-tax.ts` 檔頭列的官方來源核對；查不到的放 `unverified_fields`。`house-tax-may`、`income-tax-longterm-care-deduction` 的 note 裡「115 年順延」這類已經過去的句子一起改。
6.（data-3）`elderly-farmer-allowance` 的 summary 寫了已經過去的日期（11 月 20 日入帳）。先查農業部與勞保局是否已公布調整後的金額與施行日；有就更新數字與 sources，沒有就改成不會過期的寫法，並更新 accessed。
7.（data-4）`unemployment-benefit` 標題顯示「最高 27,480 元/月」，但這個數字不含眷屬加給。`amount.max`、`amount.min` 設 null，`amount.text` 第一句改成「平均月投保薪資的 60%（有眷屬最高 80%），最長 6 或 9 個月」。
8.（data-8）`house-tax-may` 加 `deadline.extra_lines`：自住稅率要在每年 3/22 前辦妥戶籍並申請（遇假日順延）。
9.（data-10）`tpass-commuter-pass-2026`：票價被當成補助金額。`amount.min`、`amount.max` 設 null，`amount.text` 寫票價與適用範圍。
10.（data-7）5 個 patch 檔（`labor-insurance-relief-loan` 等）的 `summary` 寫的是維護筆記，會直接顯示在項目頁「資料來源與核對」。改成給使用者看的句子，維護筆記搬到 `research/overrides.json` 的 `_why`。`build-data.mjs` 加檢查：`verification_summary` 含 `fixed_annual`、`start_year`、`end_year`、`overrides` 這些字就擋。
11.（copy-1）`research/topics/labor-benefits.json` 裡把 `related_calculator` 設成 `compound-interest` 的那一項改成合適的計算機或 null。
12.（copy-2）成長津貼的 summary 第一句改成「目前還不能領：申請方式、開始日期、受理單位都還沒公告」，立法過程移到 FAQ。資料裡的「設籍」「排富」第一次出現時在括號補白話（設籍＝戶口登記在該地；排富＝有所得上限）。
13.（copy-4）健保費勞保費繳款期限那一項的 `eligibility` 第一條改成同時講受僱者與職業工會、農漁會會員的繳法。
14.（copy-6）主管機關名稱統一（「臺北市政府都市發展局」「交通部公路局各區監理所（站）」），讓關於頁的來源清單不重複。
15.（copy-7）育兒津貼的 `year_end_notice`：標題改「還沒送育兒津貼的 2 歲以下孩子，12/31 前送」，補一行給去年出生、還沒送件的孩子。保留 sources。
16.（engine-8，選做）`labor-insurance-relief-loan`：115 年度已截止、116 年度還沒公告，列表上要看得出來（寫進 `deadline.extra_lines`）。

### 工作包 6：新增兩個項目（選做，要查官方來源）

模擬使用者找不到這兩項：國民健康署的試管嬰兒（體外受精）治療費用補助、農民退休儲金。照 `research/README.md` 的格式各加一項，每個數字附 gov.tw 來源，在 `research/kinds.json` 標類別；農民退休儲金加 `conditions.identity_any: ["farmer"]`（工作包 1 新增的欄位）。查不到原文的欄位放 `unverified_fields` 並降 `confidence`。

## 收尾

1. `npm run lint && npm run typecheck && npm test && npm run build:app`。
2. `npm run qa:native`（要 playwright，見 `CLAUDE.md`）。畫面文字改了之後，`scripts/qa/native-sim.cjs` 裡比對舊文字的檢查要跟著改；替新行為補檢查（新的兩個身分題、草稿還原、面板焦點、.ics 鬧鈴時間）。
3. 版本號升到 1.2.1（`package.json`），`store/listing.md` 的版本說明補這次的修正。
4. PR 說明列出每個工作包做了哪些 id、哪些沒做與原因。

## 已決定不做

- 原本的設計，不改：engine-7、engine-10、reminders-7、ui-6、ui-7、calc-5（只把說明移到結果下方，已列在工作包 3）。
- 重現不出來：engine-9、reminders-4。模擬環境造成：robust-4（剩幾天的算法各處一致）。
- 不做：重新整理後保留計算機輸入（calc-3）、深色模式（scope-7）、問卷再加單親／子女在學／失能長輩／非自願離職等題目（scope-3）、戶籍與居住地分開填（scope-4，只加提示文字）、沒有勞保者的健保費說明（scope-5）、遠端資料檔簽章（robust-2 的後半）、時鐘往回調後把每年重複的提醒改回今年（robust-3 的後半）。

## Codex 做不了，留給維護者

- 出簽章版 AAB：上傳金鑰不在 repo。要先在 GitHub Secrets 設好 4 個 `ANDROID_*`（見 `.github/workflows/app-build.yml` 檔頭），再手動執行「App Build (Android)」；或由持有金鑰的人在本機出。套件升級後要先 `npx cap sync android`。
- Android 實機檢查（`docs/PLAY_RELEASE.md` 1.5 節）：雲端模擬器的 WebView 在純軟體模擬下會崩潰，畫面相關的項目都沒測到。
- Play Console 的操作（建立 app、第一個 AAB、政策表單、交易商狀態聲明）。
