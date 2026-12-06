# ThreeCore x402 ML-DSA-65 検証パック v4

2026年12月6日（日本時間）確認。ThreeCoreのオフチェーン通信と電子領収書を対象にした独立試作です。DAT、EMA、CAWELONの既存コントラクト、資産、ウォレットの取引署名、Baseの決済処理は変更していません。Walletの本番ルートは変更せず、オンチェーン送信も行っていません。

## GitHubの照合と既存成果との境界

GitHubの認証済みログイン照会はユーザーID 320293329 に対して `FordPerfect2027` を返しました。Walletは名前に加えリポジトリID 1428586393でも照合しました。ご提示の `ThreeCoer2027/ThreeCore-Wallet` は照会時点で404でした。名前変更が反映される時期やプロフィールの表示名については推測せず、以下のURLの読み取り結果を採用しました。

| 照合対象 | 確認した既存成果 | 今回の差分 |
| --- | --- | --- |
| [ThreeCore-Wallet](https://github.com/FordPerfect2027/ThreeCore-Wallet/tree/c9b11761014ae843084a4aa096a7d3842a6e61db) | `src/wallet-read-scope.js` の読み取り境界。Gitツリーと既定ブランチのコード検索で該当x402実装は見つからず | Walletに埋め込まず、HTTPメッセージとJWSを検証する独立モジュール |
| [DATCORE-Affiliate](https://github.com/FordPerfect2027/DATCORE-Affiliate/tree/649247dac4a059214450dce1a7f282f99e08d68a) | `fixture-receipt.mjs` の模擬成果署名、`fixture-history.mjs` の切替履歴、`checks/history-archive.mjs` のアーカイブ検証 | 独自レシート形式や履歴管理を再実装せず、RFC 9421およびx402のJWS入力を検証。旧鍵のテストは通信・領収書のライブ受付に限る |
| [0628DAO-Protocol](https://github.com/FordPerfect2027/0628DAO-Protocol/tree/e2ff70c9037576e1836ea4d71617e60f0322c2c5) | 共通プロトコルの公開スナップショット。確認したREADMEとGitツリーに該当実装なし | 決済フローやコントラクトを変更せず、互換性試験だけを追加 |

リポジトリの確定コミットを調べた範囲の照合です。未公開ブランチや取得できなかったローカル作業まで重複なしとは断定しません。既存Affiliateの署名、履歴、アーカイブの対象テストは公開コミットの該当ファイルを変更せずに取り出し、別ディレクトリで12件すべて通過しました。このパックに既存のコードは同梱していません。

## 提案の差分と位置づけ

[x402 PR #4599 の実差分](https://github.com/x402-foundation/x402/pull/4599/files)を確認しました。確認時点で open、未マージ、先端コミットは `34eb96c0f28cf523095ac409ed478a819cdf6ec4` です。変更は2本の仕様Markdownのみです。

- `specs/extensions/http-message-signatures.md` はHTTPアルゴリズム名 `ml-dsa-65` を追加する案です。RFC 9421の署名基底に対して事前ハッシュなし、空コンテキストで署名し、FIPS 204の生の署名をHTTP Structured Fieldsのバイト列に格納します。Ed25519との併用は別ラベルです。合成アルゴリズムは定義しません。
- `specs/extensions/extension-offer-and-receipt.md` は既存のJWSに `alg=ML-DSA-65` を許す案です。署名対象は compact JWS の最初の2セグメントと区切りのピリオド。DID URLの `kid` は `AKP` 公開JWKへ対応付け、鍵とprotected headerのアルゴリズムが一致する必要があります。ここでは領収書のみを実装し、オファーの業務ルールとEIP-712は扱いません。
- 各ファイルに公開テストベクトルが1件ずつ入っています。パックの `testdata/pr-4599.json` は同コミットの差分から、公開JWK・符号化済み署名・正確な入力を抽出したものです。既知のテストデータの秘密鍵はパックに含めません。
- [PR #3783のdelivery-receipt案](https://github.com/x402-foundation/x402/pull/3783)は別提案です。このパックは同案の配送や決済の証明を実装していません。

参照先は [RFC 9421](https://www.rfc-editor.org/rfc/rfc9421.html)、[RFC 9530](https://www.rfc-editor.org/rfc/rfc9530.html)、[RFC 9964](https://www.rfc-editor.org/rfc/rfc9964.html)、[NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)です。既存RFCやFIPSへの準拠部分と、未マージのx402拡張提案は別です。

## 実行

Node.js 24.22.3 / OpenSSL 3.5.9で実行。Node本体の暗号、HTTP、テスト機能のみを使います。依存パッケージのインストールは不要です。

```sh
node --test verify.test.mjs
node measure.mjs
node verify-vectors-openssl.mjs
```

3番目はOpenSSL 3.5系のCLIがある場合の再照合です。Node側と別の呼び出し経路ですが、同一系統のOpenSSLを使用しており、独立暗号実装による再現ではありません。

プロキシと領収書の取出しまでまとめて試験する場合は、Python 3も用意します。Node.jsとPythonの標準ライブラリだけで実行できます。既定のPythonが見つからない場合は `THREECORE_PYTHON` に実行ファイルのパスを指定できます。

```sh
node --test verify.test.mjs proxy.test.mjs receipt-transport.test.mjs
node measure-proxy.mjs
node measure-proxy.mjs 50
```

TLS／HTTP/2の追加試験にはOpenSSL CLIも使います。試験実行ごとに作る短命証明書だけをクライアントで信頼し、証明書検証は無効にしません。CLIが標準の場所にない場合は `THREECORE_OPENSSL` を指定できます。

```sh
node --test verify.test.mjs proxy.test.mjs receipt-transport.test.mjs h2.test.mjs
node measure-h2.mjs
```

## コードの入り口

- `verify.mjs` の `pinnedKeys(entries)` に事前に信頼した公開JWK・用途・origin・鍵ID・利用時刻範囲を渡します。HTTPの鍵IDはJWK thumbprint、JWSはDID URLです。メッセージに埋め込まれた鍵やURLを解決しません。
- `verifyHttp(message, policy)` は、実際のリクエストURLとメソッド、レスポンスのstatus、重複を検出できるrawHeaders、必要な場合は元のbodyバイト列を受け取ります。`policy` には用途に応じた `profile`、信頼済み `resolve`、現在のUnix秒 `now`、必要な署名ラベルを渡します。既定の要件は `{ pq: 'ML-DSA-65' }` です。
- `verifyReceipt(envelope, policy)` は `{ format: 'jws', signature: … }` と、呼び出し側がすでに把握している `expected` の `resourceUrl`・`network`・`payer` を照合します。取引IDを把握している場合は `expected.transaction` も指定できます。署名検証、鍵の権限、照合コンテキストのいずれかが不一致なら例外になります。
- `verifyReceiptPair` は同じ署名済みペイロードに対する独立した2個のcompact JWSを両方必須にするローカル試験です。x402で2個のJWSを伝送するフォーマットは追加しません。HTTPの複数署名は標準の別ラベルを使います。
- `receipt-transport.mjs` の `verifySettlementReceipt` は `boundResponse` のHTTP署名と内側のJWSを続けて検証します。呼び出し側が事前指定した場所からだけ領収書を取り出し、本文への暗黙の切替は行いません。本文モードは実験用であり、既定はヘッダー内の領収書です。
- `draftResponse` と `draftRequired` は公開例に沿ったGET・クエリなしの限定プロファイルです。 `boundResponse` と `agentRequest` はThreeCore試験用の追加プロファイルで、メソッド・完全なターゲットURI・本文ダイジェストを署名に含めます。クライアント署名用のpinのoriginは、キーを受け入れるサービスのスコープです。

## 実測結果

自動テスト **47件が全件成功**。公開ベクトル2種は、正常署名を受理し、署名1ビットの変更を拒否しました。本文・ステータス・URL・支払ヘッダーの改ざん、事前ハッシュ、非空コンテキスト、鍵切替と重複期間、失効、併用時の片署名欠落も検証しました。ローカルHTTPの署名済みPOSTは204、URLまたは本文の改ざんは400を返しました。

| 署名方式 | 生の公開鍵 | 生の署名 | 同じ領収書のcompact JWS |
| --- | ---: | ---: | ---: |
| Ed25519（JWSの既存 `EdDSA` 値で比較） | 32 B | 64 B | 約366 B |
| ML-DSA-65 | 1,952 B | 3,309 B | 約4,699 B |

JWSは同一のサンプルを使用。ポートの桁数等で絶対値は変わります。このケースでの差は4,333 Bです。NodeのHTTP/1.1クライアントに設定した受信ヘッダー上限で、実際に受信／署名検証できるかを測定しました。

| 応答の構成 | ヘッダー行合計の例 | 4 KiB | 8 KiB | 16 KiB |
| --- | ---: | --- | --- | --- |
| Ed25519 HTTP署名 | 493 B | 通過 | 通過 | 通過 |
| ML-DSA-65 HTTP署名 | 4,819 B | 上限超過 | 通過 | 通過 |
| Ed25519＋ML-DSA-65 HTTP署名 | 5,103 B | 上限超過 | 通過 | 通過 |
| Ed25519 HTTP署名＋ヘッダー内ML-DSA-65領収書 | 6,897 B | 上限超過 | 通過 | 通過 |
| ML-DSA-65 HTTP署名＋ヘッダー内ML-DSA-65領収書 | 11,223 B | 上限超過 | 上限超過 | 通過 |
| 併用HTTP署名＋ヘッダー内ML-DSA-65領収書 | 11,511 B | 上限超過 | 上限超過 | 通過 |
| ML-DSA-65 HTTP署名＋本文内ML-DSA-65領収書（配置実験） | 4,827 B | 上限超過 | 通過 | 通過 |

行合計はフィールド名・値・行末を含み、ステータス行と最後の空行は含みません。ヘッダー内の領収書は実際の形に合わせてJSONをbase64化した模擬 `PAYMENT-RESPONSE` に格納しました。本文配置はPR #4599が定義した方式ではありません。8 KiBを超えるかどうかはヘッダーの内容と経路上のサービスの設定で変わります。

### 別プロセスのリバースプロキシを通過させた追試

構成はローカルNodeクライアント → PythonのHTTP/1.1リバースプロキシ → Node配信元です。プロキシの上流応答ヘッダー上限とクライアントの応答ヘッダー上限を別々に変更して、どの段で拒否されたかを区別しました。プロキシは模擬の変更試験に使った場合を除き、署名対象のフィールドや本文をそのまま転送します。

| 送信形式 | プロキシ 8 KiB／クライアント 8 KiB | プロキシ 16 KiB／クライアント 8 KiB | 両方 16 KiB |
| --- | --- | --- | --- |
| ML-DSA-65 HTTP署名のみ | 検証成功 | 検証成功 | 検証成功 |
| Ed25519 HTTP署名＋ML-DSA-65領収書（ヘッダー） | 検証成功 | 検証成功 | 検証成功 |
| ML-DSA-65 HTTP署名＋ML-DSA-65領収書（ヘッダー） | プロキシで拒否 | クライアントで拒否 | 検証成功 |
| 併用HTTP署名＋ML-DSA-65領収書（ヘッダー） | プロキシで拒否 | クライアントで拒否 | 検証成功 |
| ML-DSA-65 HTTP署名＋ML-DSA-65領収書（本文の配置実験） | 検証成功 | 検証成功 | 検証成功 |

プロキシ上限4 KiBでは、クライアントを16 KiBにしてもML-DSA-65のHTTP署名を受信できません。正常な構成で、プロキシが検証対象ヘッダーまたは本文を変更した場合は、応答がHTTP 200でも検証失敗になります。38ケースを50回、合計1,900通信繰り返し、すべて同じ期待結果でした。これは反復機能試験で、長時間負荷試験ではありません。個別結果は `results/proxy-sizes.json`、反復集計は `results/proxy-repeat-summary.json` で確認できます。

### TLS 1.3／HTTP/2のゲートウェイを通過させた追試

Nodeクライアント → TLS 1.3／HTTP/2ゲートウェイ → HTTP/1.1配信元をすべてローカルで接続。ALPNは `h2`、証明書は信頼済みと確認しました。信頼アンカーを渡さない同一試験ではTLS接続が拒否されました。HTTP/2接続を使い回して複数ストリームを同時に実行し、6形式とゲートウェイ側3上限の18応答に、それぞれクライアント側3上限の判定を適用しました。これは**54判定**であり、54回の通信や長時間負荷試験を意味しません。例外確認は別に5件です。

| 署名と領収書配置 | 受信H2フィールド量の例 | 両方8 KiB | 両方16 KiB |
| --- | ---: | --- | --- |
| ML-DSA-65 HTTP署名のみ | 5,080 B | 検証成功 | 検証成功 |
| Ed25519 HTTP署名＋ML-DSA-65領収書（ヘッダー） | 7,174 B | 検証成功 | 検証成功 |
| ML-DSA-65 HTTP署名＋ML-DSA-65領収書（ヘッダー） | 11,500 B | 上限超過 | 検証成功 |
| Ed25519・ML-DSA-65併用HTTP署名＋ML-DSA-65領収書（ヘッダー） | 11,788 B | 上限超過 | 検証成功 |
| ML-DSA-65 HTTP署名＋ML-DSA-65領収書（本文の配置実験） | 5,082 B | 検証成功 | 検証成功 |

フィールド量は [RFC 9113](https://www.rfc-editor.org/rfc/rfc9113.html#section-6.5.2) に従い、展開後の名前＋値＋各フィールド32バイトで計算しています。HPACK圧縮後の通信サイズではありません。比較した上限は実験コードが明示的に適用する値で、NodeやCDNの既定値ではありません。ゲートウェイの制限を超えた場合はこの実験用の502応答になり、クライアント側の制限を超えた場合は受信後に検証へ進まず拒否します。詳細は `results/h2-sizes.json` にあります。

HTTP/1.1から変換する際、署名対象フィールドの重複はゲートウェイで拒否。支払ヘッダーまたは本文を変更した試験と、別URL向けの署名を流した試験は、HTTP 200でも証明の検証を通過しませんでした。本文配置とゲートウェイ実装は本パックの実験で、x402の標準化を示すものではありません。

## 実運用との境界

このコードはRFC 9421／JWSの汎用ライブラリではありません。決められた署名対象、ASCIIのHTTPヘッダー、指定の署名パラメーター順、compact JWSの限定ヘッダー、単純なv1領収書スキーマだけを受け入れます。ライブ受付に限定し、時刻だけでリプレイを防げるとはみなしません。本人性を自動で確立するDID解決、失効配信、保存済み領収書の長期検証、鍵ローテーション管理・保管、実配備先のHTTP/2・CDN・Base Sepolia・x402 facilitatorとの相互運用は未検証です。領収書の署名が正しいことは、実際の決済成立やサービス提供を独立に証明するものではありません。

次は、実配備予定のリバースプロキシやCDNのヘッダー制限で同じ形式を比較します。両方をヘッダーに入れられない経路では、既存の配置を崩さずに試せる「従来HTTP署名＋ML-DSA-65領収書」を比較対象にします。HTTPにも耐量子署名が必要なら、クライアントとの形式合意を前提に本文や参照での領収書伝達を別途評価します。

## ステージング経路での1リクエスト確認

`staging-origin.mjs` はループバックでのみ待機し、指定した公開オリジンを署名対象に使います。プロキシから受け取ったHostやForwardedで署名対象を決めません。GETで模擬データを返す専用経路だけを扱い、支払署名は受け付けません。領収書には模擬データ識別用に `eip155:84532` を入れますが、Base Sepoliaへの接続や支払いは行いません。鍵は起動ごとに作り直し、24時間で失効します。標準出力に書き出すのは公開鍵の信頼設定だけです。

```sh
node staging-origin.mjs http://127.0.0.1:8942 8842 > canary-public.json
```

別ターミナルで、`staging/nginx.canary.conf.example` を使った隔離したローカル経路から確認できます。このファイルは実配備に適用した設定ではなく、この環境でNGINX自身を実行できなかったため設定例です。プロキシを使わず直結で確認する場合は、最初のコマンドのURLもポートも8842に揃えます。

```sh
node staging-probe.mjs canary-public.json pqc-body h1 8192
node staging-probe.mjs canary-public.json pqc-inline h1 16384
node staging-probe.mjs canary-public.json dual-inline h1 16384
node staging-probe.mjs canary-public.json ed-inline h1 8192
node measure-staging.mjs
node --test *.test.mjs
```

ステージングに設置する場合は、運用者が指定したHTTPSの公開オリジンで起動し、信頼済みの経路で取得した公開鍵マニフェストをクライアント側に配置します。再起動した場合は、同じ信頼経路でマニフェストも更新します。`h2` を指定するとHTTPSのHTTP/2だけで検証し、証明書チェックは無効にしません。プローブは新しいランダム値をURLに付けて1回だけGETし、転送先を追いません。現在の署名と領収書がそのURL向けに作られた場合だけ検証に通ります。期限内でも以前の応答をキャッシュから流用すると失敗します。

今回のテストで検証できたのは、ローカルのHTTP/1.1・HTTPS/1.1・TLS付きHTTP/2、独立プロセスの8 KiBプロキシ経由、古い応答の拒否です。結果の例は `results/staging-canary.json` にあります。
