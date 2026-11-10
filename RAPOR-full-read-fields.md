# Rapor: open-figma-mcp okuma araçlarının eksiksiz Figma verisi döndürmesi

Branch: `full-read-fields` (`v0.1.2` tag'inden açıldı). **Kabul tablosunun 19 satırı canlıda çalıştı.** Upstream'e push, PR ya da npm publish yapılmadı.

## Kurulum kontrolü

- Depo `%USERPROFILE%\claude projects\open-figma-mcp-hemil` klasörüne klonlandı. `v0.1.2` tag'i (`4e462c8`) npm 0.1.2'ye denk geliyor. `main`'deki sonraki iki commit sadece README'yi değiştiriyor ve `plugin/dist`'i takipten çıkarıyor.
- Tag'deki `plugin/dist/code.js`, npx önbelleğindeki kopya ile **satır sonları dışında birebir aynı**. md5 farkı yalnızca CRLF/LF'den geliyor (`\r` silindikten sonra `diff` boş). Kurulu eklenti (`%USERPROFILE%\figma-plugins\open-figma-mcp\dist\code.js`) npm kopyasıyla aynı md5.

## Değişen dosyalar

| Dosya | Ne değişti |
|---|---|
| `plugin/src/serialize.ts` (yeni) | Bütün okuma tarafı serileştirme: node, stil, paint, efekt, metin, bileşen, değişken/stil adı çözümleme, istek boyu önbellek, `refs` tablosu, bileşen özeti. Import sırasında `figma`'ya dokunmuyor; testler sahte `figma` ile yüklüyor. |
| `plugin/src/code.ts` | Eski `serializeNode` / `serializeStyles` / `serializePaints` / `serializeComponent` kaldırıldı, `serialize.ts`'ten import ediliyor. Okuma komutları her istek için tek bir önbellek bağlamı (`createContext`) kullanıyor. Değişen fonksiyonlar: `getLocalComponents`, `getSearchRoot` (+`scope`), `getDesignContext` (`nodeIds`), `scanTextNodes` (`textStyle`, `fills`), `getVariableDefs` (`nodeId`), `getFonts` ve `getAnnotations` (`scope`). Yazma komutlarına dokunulmadı. |
| `server/src/index.ts` | Sadece okuma araçlarının şeması ve açıklamaları: `scope` (`search_nodes`, `scan_text_nodes`, `scan_nodes_by_types`, `get_fonts`, `get_annotations`), `get_variable_defs`'e `nodeId`. Uzun sürebilecek araçlarda timeout 60 sn. Yazma araçları ve deny listesi aynı. |
| `plugin/test/serialize.test.ts` (yeni) | 36 birim testi (31 serializer + 5 export) (sahte node'lar, kabul tablosundaki node'lar örnek alındı). |
| `package.json` | `npm test` script'i: `node --import tsx --test`. Yeni paket eklenmedi. |
| `plugin/dist/code.js` | Yeniden build (manifest bu dosyayı yüklüyor). |

## Test ve build sonuçları

- `npm test`: **36/36 geçti** (7 grup: kenarlık, yerleşim, bileşen, değişken/stil, metin parçaları, paint/maske/köşe/efekt, çıktı temizliği).
- `npm run build`: hatasız (`plugin/dist/code.js` 106.7 kb, es2017).
- `npm run typecheck`: hatasız. Not: bu script sadece sunucuyu kontrol ediyor. Eklenti kodu (`plugin/src`) projede hiç tip kontrolünden geçmiyor (`@figma/plugin-typings` yok). Bu durum zaten böyleydi, değiştirmedim.
- Ek smoke test: derlenmiş `plugin/dist/code.js` bir VM'de sahte `figma` ile çalıştırıldı ve gerçek bridge komutları gönderildi. 10/10 geçti: `get_local_components` set + varyant gruplaması, `search_design_system("Selection Item")`, `search_nodes` varsayılan kapsam ve `scope: document`, `scan_text_nodes` textStyle/fills, `get_node` refs, varyantta atan getter, `get_design_context nodeIds`, `get_variable_defs nodeId`.

## Yeni çıktı biçimi

Var olan alanlar aynı biçimde duruyor. Görünür SOLID dolgu yine hex string.

- `styles.stroke`: `{ weight }` ya da `{ weights: [top, right, bottom, left] }`, `align`, `dash`, `cap`, `join`. Sadece kenarlık varsa yazılıyor. `styles.strokes` eskisi gibi.
- `styles.autoLayout`: sadece `layoutMode !== "NONE"` ise. İçindeki 8 eski alan hep birlikte yazılıyor. Eklenenler: `layoutWrap` (WRAP ise), `counterAxisSpacing`, `counterAxisAlignContent`, `itemReverseZIndex`, `strokesIncludedInLayout`.
- `styles.layout`: `horizontal` / `vertical` (FIXED/HUG/FILL; node auto-layout ise ya da auto-layout içindeyse), `grow`, `align: "STRETCH"`, `positioning: "ABSOLUTE"`, `minWidth` / `maxWidth` / `minHeight` / `maxHeight`.
- `styles`: `radii: [tl, tr, br, bl]` (radius mixed ise), `cornerSmoothing`, `blendMode`, `rotation`, `clipsContent: true`, `fillStyle` / `strokeStyle` / `effectStyle` / `gridStyle` (stil adı). `effects` artık hex renkli ve sade.
- Node düzeyi: `isMask` (+ `maskType` ALPHA değilse). Bileşen alanları: `component` (instance'ın ana bileşeni: `id`, `name`, `key`, `remote`, `set`), `componentProperties`, `componentPropertyDefinitions`, `variantProperties`, `componentPropertyReferences`. COMPONENT / COMPONENT_SET için `key`, `remote`, `description`.
- `vars`: bağlı değişkenlerin adları. `fills` / `strokes` paint sırasıyla hizalı (bağlı olmayan paint için `null`), diğerleri Figma alan adıyla (`paddingTop`, `itemSpacing`, `fontSize` ...). Dört köşe aynı değişkene bağlıysa `cornerRadius`, dört kenar kalınlığı aynıysa `strokeWeight` olarak birleşiyor. Çözülemeyen değişkende id olduğu gibi kalıyor.
- `refs` (sadece kök node'da): `variables` ve `styles` tabloları, adla anahtarlı. `collection`, `type`, `remote`; `full` modunda ayrıca `id` ve `key`. `figma_get_nodes_info`'da her kök kendi tablosunu taşıyor. Arama/tarama sonuçlarında `refs` yok, adlar satır içinde.
- `text`: artık `compact`'ta da var. Eklenenler: `fontWeight`, `textAlignVertical`, `textCase`, `textDecoration`, `textAutoResize`, `paragraphSpacing`, `paragraphIndent`, `textTruncation`, `maxLines`, `leadingTrim`, `textStyle`. Karışık stilde alan yine `"mixed"` yazılıyor, yanında `segments: [{ start, end, characters, <sadece karışık alanlar>, vars? }]` geliyor.
- Paint: görünmez olan `{ color, visible: false }` (ya da `{ type, visible: false, ... }`). NORMAL dışı karışım `{ color, blendMode }`. Gradient: `stops` (hex + `position`) ve `handles` (REST'teki `gradientHandlePositions` ile aynı kural, `gradientTransform`'dan hesaplanıyor; `full`'da ham `gradientTransform` da var). IMAGE: `imageHash`, `scaleMode`, `scalingFactor`, `rotation` (`full`'da `filters`, `imageTransform`).

### Örnek: `2229:3585` (`detail: full`; canlı çıktı değil)

Yapı, serializer birim testi fixture'ı üzerinde çalıştırılarak üretildi. `bounds` ve renkler eski MCP'nin canlı çıktısından alındı; `…` ile kısaltılan yerler fixture'a özgü sahte değerler.

```json
{
  "id": "2229:3585", "name": "State=Pressed, Icon=Chevron", "type": "COMPONENT",
  "bounds": { "x": 20, "y": 25, "width": 420, "height": 114 }, "visible": true,
  "styles": {
    "fills": ["#111827", "#1846ff29"],
    "strokes": ["#60a5fa"],
    "stroke": { "weight": 2, "align": "OUTSIDE" },
    "cornerRadius": 8,
    "autoLayout": { "layoutMode": "HORIZONTAL", "paddingTop": 32, "paddingRight": 32, "paddingBottom": 32, "paddingLeft": 32, "itemSpacing": 24, "primaryAxisAlignItems": "MIN", "counterAxisAlignItems": "CENTER" },
    "layout": { "horizontal": "FIXED", "vertical": "HUG" }
  },
  "key": "…",
  "variantProperties": { "State": "Pressed", "Icon": "Chevron" },
  "vars": { "fills": ["Layer/layer1", "Interaction/interaction-selected"], "strokes": ["Border/border-focus"] },
  "children": [
    { "id": "2229:3586", "name": "arrow_forward", "type": "INSTANCE", "…": "…",
      "componentPropertyReferences": { "visible": "Show Icon#2229:44" } }
  ],
  "refs": { "variables": {
    "Border/border-focus": { "collection": "…", "type": "COLOR", "remote": true, "id": "…", "key": "…" },
    "Interaction/interaction-selected": { "…": "…" },
    "Layer/layer1": { "…": "…" }
  } }
}
```

## Kararlar (brief'te bana bırakılanlar)

- **compact ile full farkı:** Kod için gereken her şey (autoLayout, layout, stroke, text, bileşen alanları, vars, refs) `compact`'ta da var. Sadece `full`'da olanlar: `refs` içindeki `id` / `key`, gradient'in ham `gradientTransform`'ı, IMAGE `filters` / `imageTransform`. `minimal` eskisi gibi (id/name/type/bounds/visible/characters).
- **pluginData** kaldırılmadı. Sadece boşken yazılmıyor; screen registry akışı bu alanı kullanıyor.
- **`visible: true` hâlâ her node'da yazılıyor.** Alanı kaldırırsak `!node.visible` diye kontrol eden bir tüketici her node'u gizli sanar. Geriye uyumluluk için dokunmadım.
- **`figma_get_design_context` + `nodeIds`:** `nodeId` verilmezse her id için bir ağaç döndürüyor (dizi, `figma_get_nodes_info` gibi). Önceden `nodeIds` sessizce yok sayılıp seçim/sayfa dönüyordu.
- **Bileşen listesi:** `variants` alanı set başına en fazla 100 varyant listeliyor, toplam sayı `variantCount`'ta. Binlerce varyantlı ikon setleri çıktıyı şişirmesin diye.
- **Değişken adı çakışması:** Aynı adlı iki değişken (farklı koleksiyon) aynı istekte çıkarsa ikincisi `Ad (Koleksiyon)` olarak yazılıyor.

## Geriye uyumluluk notları (bilinçli değişiklikler)

- `locked: false`, boş `pluginData: {}`, boş `fills: []` / `strokes: []` ve sıfırlı `autoLayout` bloğu artık yazılmıyor. Alan yoksa varsayılan değer demek. Bu alanların her zaman var olduğunu varsayan bir tüketici etkilenir.
- Görünmez SOLID paint artık string değil `{ color, visible: false }` nesnesi. Brief'teki hata düzeltmesi bu; `set_fills` / `set_strokes`'un döndürdüğü özet de aynı `serializePaints`'i kullanıyor.
- SOLID dışı paint'ler `{ type }` yerine ayrıntılı nesne.
- `figma_get_local_components` ve `figma_get_libraries` artık bütün sayfaları yüklüyor (`loadAllPagesAsync`). Büyük dosyada daha yavaş olabilir, timeout 60 sn'ye çıkarıldı.

## Plugin API'sinin vermediği bilgiler

- **`lineHeight: AUTO` iken piksel değeri:** Plugin API'sinde `lineHeightPx` yok ve fontun ölçüleri de alınamıyor. Bu yüzden değer, kutunun yüksekliği ölçülerek bulunuyor: `text.lineHeightPx` (ayrıntısı aşağıda, "AUTO satır yüksekliği" bölümünde).
- **`figma.getLocalComponentsAsync` / `figma.getLocalComponents`:** Plugin API'sinde böyle fonksiyonlar yok. Eski kod bu yüzden hep `[]` dönüyordu (canlıda da `[]` geldi). Yerine `findAllWithCriteria` kullanılıyor.
- Gradient açısı doğrudan verilmiyor. `handles` normalize koordinatta; dikdörtgen olmayan node'da CSS açısına çevirirken en-boy oranı hesaba katılmalı.


## AUTO satır yüksekliği (`text.lineHeightPx`)

Dosyadaki 518 AUTO metin incelendi. **Figma her satırı tam piksele yuvarlayarak çiziyor:** Elza 16px → 19 (REST'in 19.2'si değil; 4 satırlık kutu 76 = 4 × 19), Inter 32px → 39, Elza 32px → 38. Otomatik boyutlu bir metin kutusu tam olarak "satır sayısı × bu değer" yüksekliğinde. Bu yüzden ölçülen değer Figma'nın gerçekte çizdiği satır yüksekliği; CSS'te `line-height: 19px` tasarımla birebir aynı yüksekliği verir (REST'in 19.2'si satır başına 0.2px fark yaratırdı).

Değer sadece kesin olduğunda yazılıyor:

- `textAutoResize: WIDTH_AND_HEIGHT`: metin kaydırılmıyor, satır sayısı = satır sonu sayısı + 1.
- `textAutoResize: HEIGHT`: metin kaydırılabilir. 1.0–1.5 × fontSize aralığında tam piksel veren **tek bir** satır sayısı varsa yazılıyor; birden fazla olasılık varsa yazılmıyor.
- Yazılmadığı durumlar: sabit (`NONE`) ya da kısaltılmış (`TRUNCATE`) kutular, karışık font/boyut, `leadingTrim`, `paragraphSpacing`.

Bütün dosyada deneme (gerçek veriye aynı kural uygulandı): **518 metnin 513'ünde değer bulundu; aynı font/boyut hiçbir yerde iki farklı değer vermedi** (ör. Elza Semibold 20px: 102 metinde de 24). Bulunamayan 5 metnin hepsi sabit yükseklikli (`NONE`) kutu. Birim testleri: 3 yeni test. **Canlıda çalıştı:** `2199:1894` → `lineHeight: { unit: "AUTO" }`, `lineHeightPx: 19`.

Ölçülen değerler: Elza 16 → 19, 18 → 22, 20 → 24, 24 → 29, 32 → 38, 36 → 43, 40 → 48, 48 → 58, 60 → 72, 64 → 77, 128 → 154; Inter 16 → 19, 18 → 22, 20 → 24, 24 → 29, 32 → 39, 48 → 58, 64 → 77, 96 → 116; Roboto Mono 16 → 21.

## Kabul tablosu (canlı, 10.11.2026)

Eklenti klondan yeniden import edildi; MCP kaydı klondaki `server/dist/index.js`'e çevrildi (`claude mcp get`: Connected). Bu oturumun MCP sunucusu yeniden bağlanmadan sonra da eski araç şemasını gösterdi (peer modunda, 0.1.2 açıklamaları). Veriyi eklenti ürettiği için node satırları yine de yeni kodu ölçüyor. Yeni sunucu parametreleri (`scope`, `get_variable_defs nodeId`, `get_design_context nodeIds`) klondaki `BridgeClient` ile köprüye doğrudan gönderilerek denendi; yalnızca okuma komutları kullanıldı.

| Node | Ne | Sonuç | Canlı çıktı |
|---|---|---|---|
| `2199:1891` | Cart Total satırı | **çalıştı** | `stroke.weights [0,0,1,0]`, `INSIDE`, `#4b5563`, `vars.strokes ["Border/border-secondary"]`; `FILL`/`HUG`, `align: STRETCH`; padding `12/0/12/0`, gap 8 (bunlar da `Spacing` değişkenlerine bağlı) |
| `2199:1893` | shopping_basket | **çalıştı** | INSTANCE 16×16; `component` `2163:2037` "Style=Outlined", `remote: true`, `key` var, set `2163:2035` "shopping_basket" (id'ler REST ile aynı çıktı) |
| `2199:1894` | Cart Total metni | **çalıştı** | `textStyle: "Label/label-sm"`, `textAutoResize: HEIGHT`, `FILL`/`HUG`, `grow: 1`, `fontWeight: 500` |
| `2206:857` | Cart Summary | **çalıştı** | `FIXED`/`HUG`, padding `0/8/0/8`, `VERTICAL` |
| `2228:3429` | Navigation Action 48×48 | **çalıştı** | `stroke {weight 1, INSIDE}`, `#4b5563`, radius 8, `HUG`/`HUG`, padding 8 |
| `2228:3433` | Navigation Action set | **çalıştı** | `Type` VARIANT [Back, Close, Trash]; set çerçevesi `dash [10,5]` |
| `2163:1003` | Selection Item set | **çalıştı** | beş tanım da beklenen tip/varsayılanla (State varsayılanı Pressed) |
| `2163:1004` | Default varyant | **çalıştı** | `variantProperties`; 2px `OUTSIDE`; `FIXED`/`HUG`; `Layer/layer1`, `Border/border-primary`; tanım okuma hatası isteği düşürmedi |
| `2229:3585` | Pressed varyant | **çalıştı** | `#111827` + `#1846ff29`; `Layer/layer1` + `Interaction/interaction-selected`; stroke `Border/border-focus`, 2px `OUTSIDE` |
| `2229:3586` | arrow_forward | **çalıştı** | `componentPropertyReferences.visible = "Show Icon#2229:44"` |
| `2229:3539` | Action Button | **çalıştı** | `FIXED`/`FIXED`; `Text#2229:34` TEXT "Action", `Icon#2236:17` BOOLEAN true; `cornerRadius: 0` + radius değişkenleri (aşağıdaki bulguya bak) |
| `2236:1548` | Action Button ikonu | **çalıştı** | `componentPropertyReferences.visible = "Icon#2236:17"` |
| `2229:3537` | Action Button metni | **çalıştı** | `componentPropertyReferences.characters = "Text#2229:34"`, `WIDTH_AND_HEIGHT`, stil adı `Label/label-lg` görünüyor |
| `2213:1583` | Header | **çalıştı** | `FIXED`/`HUG`; `Search#2213:2`, `Help#2213:3`, `Logout#2213:4`, `Logo#2213:5` BOOLEAN true |
| `2213:1688` | Logo instance | **çalıştı** | ana bileşen `2213:1687` (yerel, `remote` yok); `visible = "Logo#2213:5"`; `HUG`/`HUG` |
| `2188:1112` | Bounding box | **çalıştı** | `isMask: true` |
| `2206:885` | Loading | **çalıştı** | `HUG`/`HUG`; `Label#2213:0` TEXT "Başlıyor" |
| — | search_design_system / get_local_components | **çalıştı** | `search_design_system("Selection Item")` → `2163:1003` (sayfa "Components 🧩", 8 varyant gruplu). `get_local_components` aynı listeyi kullanıyor |
| `2188:1113`, `2213:1687` | SVG export | **çalıştı** | path'li SVG; sırasıyla 1 ve 11 path |

Ek canlı kontroller (yeni sunucu parametreleri, köprü üzerinden):

- `search_nodes "Cart Total"`: varsayılan kapsamda 0 sonuç (Cover sayfası, eski davranış). `scope: "document"` ile 7 sonuç (`2199:1894` ve instance kopyaları).
- `scan_text_nodes nodeId 2199:1891`: her metinde `textStyle: "Label/label-sm"` ve `fills: ["#d1d5db"]`.
- `get_design_context nodeIds [2199:1893, 2213:1688]`: iki ağaçlı dizi döndü.
- `get_variable_defs nodeId 2199:1891`: 3 koleksiyon (Spacing, Color / Semantic, Typography) ve 8 kütüphane değişkeni, hepsi `remote`. İkonun içindeki `Icon/icon-secondary` da var.

## Canlı denemeden sonra yapılan düzeltme

Kütüphanedeki `Spacing` koleksiyonunda değişken adları sadece sayı (`2`, `3`, `6`, `8` ...). `vars.paddingTop: "8"` padding 32 iken değer gibi okunuyordu. Artık sadece rakamdan oluşan adlar koleksiyon adıyla yazılıyor: `vars.paddingTop: "Spacing/8"`. `refs`'te gerçek ad `name: "8"` olarak duruyor. Diğer adlar değişmedi (`Layer/layer1`, `rounded-lg` ...). Birim testi eklendi (28/28). **Canlıda çalıştı:** `2163:1004` → `vars.paddingTop: "Spacing/8"`, `itemSpacing: "Spacing/6"`, `refs`: `{ name: "8", collection: "Spacing", type: "FLOAT", remote: true }`.

## Çoklu SVG dışa aktarma takılması (`figma_get_screenshot`)

**Sorun:** Birden fazla ikonu tek çağrıda SVG olarak istemek bağlantıyı koparıyor gibi görünüyordu. Köprü üzerinden ölçüldü (sadece okuma):

- Tek ikon SVG: 1–2 ms. Beş ayrı istek aynı anda: 8 ms. Üç ikon PNG, tek çağrıda: ~20 ms.
- **Üç ikon SVG, tek çağrıda: her seferinde ~3 sn.** Başka denemelerde 16 sn sürdü ya da 2 dakikada hiç cevap gelmedi (köprü zaman aşımı → "bağlantı koptu" görüntüsü). Eklenti bu sırada canlıydı; diğer komutlara cevap veriyordu.

**Neden:** Eklenti ikonları sırayla dışa aktarıyordu (`for` içinde `await exportAsync`). Figma her sonraki SVG'yi bir sonraki ekran karesine bırakıyor gibi davranıyor. Figma penceresi arka plandayken bu saniyeler sürüyor; küçültülmüş ya da görünmezken hiç gelmeyebiliyor.

**Düzeltme** (`plugin/src/export.ts`, `getScreenshot` bunu kullanıyor):

- Bütün dışa aktarmalar aynı anda başlatılıyor (`Promise.all`; çok büyük seçimlerde 25'lik dalgalar halinde).
- Bir node hata verirse istek düşmüyor; o node için `{ nodeId, nodeName, format, error }` dönüyor, diğerleri `base64` ile geliyor.
- Sunucu: `figma_save_screenshots` ve `figma_export_frames_to_pdf`, `error` dönen node'u dosyaya yazmaya çalışmıyor; hatayı sonuca yazıyor.
- Çıktı biçimi aynı (`exports[]`, sıra korunuyor).

**Testler:** `plugin/test/export.test.ts`, 5 test. Sahte Figma, bütün dışa aktarmalar başlamadan hiçbirini bitirmiyor. Yeni kod bu testi geçiyor, eski sıralı döngü aynı testte takılıyor (kontrol testi). Toplam 36/36.

**Canlı kontrol (eklenti yeniden çalıştırıldıktan sonra): çalıştı.** Tek çağrıda 3 ikon 16 ms, 5 ikon 4 ms, 20 ikon 23 ms, dosyadaki 28 farklı ikonun hepsi 31 ms; hepsi geçerli SVG, hata yok. Önce 3 ikon ~3 sn sürüyor ya da hiç gelmiyordu.

## Tasarım dosyasında görülenler (kod dışı)

- **Action Button (`2229:3539`):** üç köşe `Radius/rounded-none`'a bağlı, `topRightRadius` ise `Spacing` koleksiyonundaki `0` değişkenine bağlı. Değer aynı (0) ama token yanlış koleksiyondan.
- **İki "Selection Item" seti:** `2163:1003` ve `2340:478`, aynı sayfada (Components 🧩), aynı konum ve boyutta (1605, 411, 460×1101), aynı tanımlarla üst üste duruyor. İkincisi kopya gibi görünüyor; bu oturum Figma'ya hiç yazmadı.
- `Label/label-sm` stilinin `remote` bayrağı plugin API'sinde `true` gelmedi (id `S:<key>,` biçiminde, kütüphane stili gibi görünüyor). Değer uydurulmadı; API ne veriyorsa o yazılıyor.

## Kalan notlar

- Bu oturumun araç şeması eski kaldı. Yeni oturumda (ya da MCP sunucusu tamamen yeniden başlatılınca) `scope` / `nodeId` parametreleri normal araç çağrısıyla kullanılabilir.
- `figma_save_screenshots` için `FIGMA_MCP_EXPORT_DIR` kararı sende, kod değişikliği yapılmadı.
- Geri dönmek için: `claude mcp remove open-figma-mcp -s user`, sonra eski `cmd /c npx -y open-figma-mcp@latest` komutuyla yeniden ekle. Eski config yedeği oturumun scratchpad klasöründe (`claude.json.bak`).
