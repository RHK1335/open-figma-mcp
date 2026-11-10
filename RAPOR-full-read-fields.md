# Rapor: open-figma-mcp okuma araçlarının eksiksiz Figma verisi döndürmesi

Branch: `full-read-fields` (`v0.1.2` tag'inden açıldı), commit `137d02c`. Upstream'e push, PR ya da npm publish yapılmadı.

## Kurulum kontrolü

- Depo `%USERPROFILE%\claude projects\open-figma-mcp-hemil` klasörüne klonlandı. `v0.1.2` tag'i (`4e462c8`) npm 0.1.2'ye denk geliyor. `main`'deki sonraki iki commit sadece README'yi değiştiriyor ve `plugin/dist`'i takipten çıkarıyor.
- Tag'deki `plugin/dist/code.js`, npx önbelleğindeki kopya ile **satır sonları dışında birebir aynı**. md5 farkı yalnızca CRLF/LF'den geliyor (`\r` silindikten sonra `diff` boş). Kurulu eklenti (`%USERPROFILE%\figma-plugins\open-figma-mcp\dist\code.js`) npm kopyasıyla aynı md5.

## Değişen dosyalar

| Dosya | Ne değişti |
|---|---|
| `plugin/src/serialize.ts` (yeni) | Bütün okuma tarafı serileştirme: node, stil, paint, efekt, metin, bileşen, değişken/stil adı çözümleme, istek boyu önbellek, `refs` tablosu, bileşen özeti. Import sırasında `figma`'ya dokunmuyor; testler sahte `figma` ile yüklüyor. |
| `plugin/src/code.ts` | Eski `serializeNode` / `serializeStyles` / `serializePaints` / `serializeComponent` kaldırıldı, `serialize.ts`'ten import ediliyor. Okuma komutları her istek için tek bir önbellek bağlamı (`createContext`) kullanıyor. Değişen fonksiyonlar: `getLocalComponents`, `getSearchRoot` (+`scope`), `getDesignContext` (`nodeIds`), `scanTextNodes` (`textStyle`, `fills`), `getVariableDefs` (`nodeId`), `getFonts` ve `getAnnotations` (`scope`). Yazma komutlarına dokunulmadı. |
| `server/src/index.ts` | Sadece okuma araçlarının şeması ve açıklamaları: `scope` (`search_nodes`, `scan_text_nodes`, `scan_nodes_by_types`, `get_fonts`, `get_annotations`), `get_variable_defs`'e `nodeId`. Uzun sürebilecek araçlarda timeout 60 sn. Yazma araçları ve deny listesi aynı. |
| `plugin/test/serialize.test.ts` (yeni) | 27 birim testi (sahte node'lar, kabul tablosundaki node'lar örnek alındı). |
| `package.json` | `npm test` script'i: `node --import tsx --test`. Yeni paket eklenmedi. |
| `plugin/dist/code.js` | Yeniden build (manifest bu dosyayı yüklüyor). |

## Test ve build sonuçları

- `npm test`: **27/27 geçti** (7 grup: kenarlık, yerleşim, bileşen, değişken/stil, metin parçaları, paint/maske/köşe/efekt, çıktı temizliği).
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

- **`lineHeight: AUTO` iken piksel değeri:** Plugin API'sinde `lineHeightPx` karşılığı yok. `{ unit: "AUTO" }` olarak kalıyor, değer uydurulmadı.
- **`figma.getLocalComponentsAsync` / `figma.getLocalComponents`:** Plugin API'sinde böyle fonksiyonlar yok. Eski kod bu yüzden hep `[]` dönüyordu (canlıda da `[]` geldi). Yerine `findAllWithCriteria` kullanılıyor.
- Gradient açısı doğrudan verilmiyor. `handles` normalize koordinatta; dikdörtgen olmayan node'da CSS açısına çevirirken en-boy oranı hesaba katılmalı.

## Kabul tablosu

**Hiçbir satır canlı denenmedi.** Canlı deneme, eklentinin klondan yeniden import edilmesini ve MCP kaydının klona çevrilmesini bekliyor (aşağıda). "Birim testi" sütunu aynı durumu sahte node ile test eden testi gösteriyor; canlı sonucun yerine geçmez.

| Node | Ne | Canlı sonuç | Birim testi / not |
|---|---|---|---|
| `2199:1891` | Cart Total satırı | denenemedi | var: weights `[0,0,1,0]`, INSIDE, stroke değişken adı, FILL/HUG, STRETCH, padding, gap |
| `2199:1893` | shopping_basket ikonu | denenemedi | var: `component.remote`, `key`, `set.name` |
| `2199:1894` | Cart Total metni | denenemedi | var: `textStyle`, HEIGHT, FILL/HUG, grow 1, fontWeight 500 |
| `2206:857` | Cart Summary | denenemedi | var: FIXED/HUG, padding, VERTICAL |
| `2228:3429` | Navigation Action 48×48 | denenemedi | kenarlık / radius / HUG yolları test edildi |
| `2228:3433` | Navigation Action set | denenemedi | set tanımları + dash `[10,5]` test edildi (Selection Item fixture'ında) |
| `2163:1003` | Selection Item set | denenemedi | var: beş tanımın hepsi |
| `2163:1004` | Default varyant | denenemedi | var: variantProperties, 2px OUTSIDE, FIXED/HUG, fill/stroke değişken adları |
| `2229:3585` | Pressed varyant | denenemedi | var: iki dolgu + iki değişken adı, stroke `Border/border-focus` |
| `2229:3586` | arrow_forward | denenemedi | var: `componentPropertyReferences.visible` |
| `2229:3539` | Action Button | denenemedi | var: değişkene bağlı radius 0 (`cornerRadius: 0` + `vars.cornerRadius`) |
| `2236:1548` | Action Button ikonu | denenemedi | `componentPropertyReferences` yolu test edildi |
| `2229:3537` | Action Button metni | denenemedi | `characters` referansı ve stil adı yolu test edildi |
| `2213:1583` | Header | denenemedi | BOOLEAN tanımlar yolu test edildi |
| `2213:1688` | Logo instance | denenemedi | yerel ana bileşende `remote` yazılmıyor |
| `2188:1112` | Bounding box | denenemedi | var: `isMask: true` |
| `2206:885` | Loading | denenemedi | TEXT tanımı yolu test edildi |
| — | search_design_system / get_local_components | denenemedi | smoke test: `2163:1003` bulunuyor |
| `2188:1113`, `2213:1687` | SVG export | denenemedi | `getScreenshot`'a dokunulmadı; regresyon beklenmiyor ama canlı bakılmalı |

## Canlı deneme için gerekenler (geliştirici)

1. Figma Desktop → Plugins → Development → Import plugin from manifest → `%USERPROFILE%\claude projects\open-figma-mcp-hemil\plugin\manifest.json`, sonra eklentiyi çalıştır. Manifest id'si (`open-figma-mcp-local`) kurulu eklentiyle aynı; eski import'u kaldırmak ya da yerine koymak gerekebilir.
2. `~/.claude.json`'daki `open-figma-mcp` kaydını `cmd /c npx -y open-figma-mcp@latest` yerine `node "%USERPROFILE%\claude projects\open-figma-mcp-hemil\server\dist\index.js"`'e çevir (onay verirsen ben yaparım). Ardından Claude Code'da `/mcp` ile yeniden bağlan.
3. Sonra kabul tablosu canlı denenir; bu rapordaki "Canlı sonuç" sütunu doldurulur.

`figma_save_screenshots` için `FIGMA_MCP_EXPORT_DIR` kararı sende, kod değişikliği yapılmadı.
