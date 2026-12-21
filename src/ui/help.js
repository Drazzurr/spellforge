/*
 * Spellforge help: tooltips for every option, small info buttons beside section captions,
 * and the Help and tutorials guide (Settings > Help and tutorials, or the editor's Export
 * menu and panel header).
 *
 * Loaded on every page (the editor through shell-tail.html, the phone Home through
 * index.html). It is lazy: nothing is attached to the controls up front. When the pointer
 * rests on something (mouse), or a finger presses and holds it (touch), the element and its
 * parents are checked against the hint list below. Only the small info buttons are added to
 * the page, beside captions, by a scan that runs after the page changes (throttled).
 *
 * Settings > Help and tutorials > "Show help tips" turns all of it off (pref hideTips).
 */
(() => {
  if (window.SpellforgeHelp) return;
  const doc = document;

  // ------------------------------------------------------------------ hint text
  // [selector, hint, guide topic (optional), text test (optional)]
  // Checkbox rows use label:has(...) so the whole row (text and box) shows the hint.
  const RULES = [
    // ---- editor: top bar
    ['.sf-top .sf-home', 'Back to Home: your library, collections, templates and settings. The card you are working on is saved to your library automatically, just as it is.', 'start'],
    ['.sf-app-menu', 'App menu: File, Edit, View and Help, with keyboard shortcuts. Pressing Alt on its own opens it too.', 'shortcuts'],
    ['.sf-card-title', 'The card you are editing. Its name comes from the card\'s title text.'],
    ['.sf-top [aria-label="Undo"]', 'Undo your last change to the card (Ctrl+Z).', 'shortcuts'],
    ['.sf-top [aria-label="Redo"]', 'Redo a change you undid (Ctrl+Y).', 'shortcuts'],
    ['.sf-top [aria-label="New"]', 'Start a new card from a card type: regular, saga, planeswalker, battle, token and more. The card you were working on is saved to your library automatically first.', 'first-card'],
    ['.sf-top [aria-label="Library"]', 'Open the cards you have saved: search, open, rename, delete, sets and decks (Ctrl+L).', 'library'],
    ['.sf-top [aria-label="Save"]', 'Save this card to your library now (Ctrl+S). Spellforge also saves it for you whenever you go Home, open or start another card, or close the app.', 'library'],
    ['.sf-top [aria-label="Export"]', 'Pictures (PNG, JPEG), Tabletop Simulator decks, print sheets, card files, templates and this help.', 'tts'],
    ['.sf-help-menu-item', 'How every part of Spellforge works, step by step.'],
    // ---- editor: sections
    ['.sf-rail-btn[data-section="frame"]', 'Frame: the card\'s border, colours and layers. Also auto frame, My frames and two-sided cards.', 'frames'],
    ['.sf-rail-btn[data-section="text"]', 'Text: name, mana cost, type line, rules text, P/T and every other text box. Symbol buttons insert mana and tap symbols.', 'text'],
    ['.sf-rail-btn[data-section="art"]', 'Art: upload a picture or fetch real card art, then drag and zoom it on the card.', 'art'],
    ['.sf-rail-btn[data-section="setSymbol"]', 'Set symbol: the expansion symbol beside the type line, coloured by rarity.', 'symbols'],
    ['.sf-rail-btn[data-section="watermark"]', 'Watermark: the faint emblem behind the rules text (guild, faction or set symbol).', 'symbols'],
    ['.sf-rail-btn[data-section="bottomInfo"]', 'Collector: the small print at the bottom: number, rarity, set code, language, artist, year and serial number.', 'symbols'],
    ['.sf-rail-btn[data-section="import"]', 'Import: pull in a real card by name, paste card text, and Card Conjurer\'s bulk tools.', 'real-cards'],
    ['.sf-rail-btn.sf-rail-extra', 'Extra options for this card type, such as planeswalker abilities, saga chapters or class levels.', 'first-card'],
    ['.sf-zoom-label', 'Fit the whole card on screen. The buttons beside it zoom the view, not the art.'],
    ['.sf-zoom [aria-label="Zoom in"]', 'Zoom the view in to check small details. This does not change the card.'],
    ['.sf-zoom [aria-label="Zoom out"]', 'Zoom the view out. This does not change the card.'],
    ['.sf-stage .sf-card', 'Drag on the card to move the art, scroll or pinch to zoom it. Tick "move set symbol instead of art" (Set symbol tab) to move the symbol.', 'art'],
    ['.sf-sym-reminder', 'Adds or removes reminder text for keywords in the rules box, like "Flying (This creature can\'t be blocked except by creatures with flying or reach.)".', 'text'],
    // ---- Card Conjurer: frame tab
    ['#autoFrame', 'Automatic frame: rebuilds the frame from the mana cost and type line as you type. Choose Disabled to keep frames you made by hand. Spellforge also stops it for a card once you edit its layers yourself.', 'frames'],
    ['label:has(>#autoframe-always-nyx)', 'Use the starry Nyx frame for enchantment creatures and other enchantments when auto frame builds the frame.', 'frames'],
    ['#selectFrameGroup', 'Frame group: the family of frames (Regular, Showcase, Planeswalker, Saga, Token...). Pick a group, then a pack.', 'frames'],
    ['#selectFramePack', 'Frame pack: one frame style inside the group, like M15 Regular or Borderless. Its frame images and masks show below.', 'frames'],
    ['#frameSearch', 'Type part of a frame\'s name and press Enter to find it in any group.', 'frames'],
    ['#loadFrameVersion', 'Load Frame Version: sets up the text boxes, art window and symbol spots for this pack. Do it whenever you switch to a different layout.', 'frames'],
    ['label:has(>#autoLoadFrameVersion)', 'Load the frame version for you every time you pick a pack.', 'frames'],
    ['#frame-picker', 'Frame images in this pack. Tap one to pick it, then Add Frame to Card. Double-click adds it straight away.', 'frames'],
    ['#mask-picker', 'Masks cut the frame image down to one part (border, pinline, title bar, type bar, rules box...). "No mask" uses the whole frame.', 'frames'],
    ['#addToFull', 'Add the picked frame image, cut by the picked mask, as a new layer on top of the card.', 'frames'],
    ['#addToRightHalf, #addToLeftHalf, #addToMiddleThird, #addToTopHalf, #addToBottomHalf', 'Add the frame to only part of the card. Use a different colour on each half for two-colour or hybrid frames.', 'frames'],
    ['#frame-list', 'The card\'s frame layers, top first. Drag to reorder. Tap a layer to change its opacity, position, size or colour; x removes it.', 'frames'],
    ['input[oninput*="uploadFrameOption"]', 'Upload your own frame picture (a PNG with a see-through art window). It joins the frame images above.', 'showcase'],
    ['input[onchange*="uploadFrameOption"]', 'Paste a web link to a frame picture.', 'showcase'],
    ['label:has(>#rounded-corners)', 'Round the corners in exported pictures, like a real card. Untick for square corners (some print shops want those).', 'print'],
    ['label:has(>#show-guidelines), label:has(>#show-guidelines-2)', 'Show guide boxes for the text, art, watermark and set symbol while you line things up.'],
    ['label:has(>#highlight-transparencies)', 'Fill see-through parts of the card with a bright colour so gaps between frame layers stand out.', 'frames'],
    ['.sf-myframes-import', 'Import frame styles: the zip from the showcase frame kit, or single frame PNGs. They stay on this device and show in the list below.', 'showcase'],
    ['.sf-myframes-list', 'Your imported frame styles. Tap one to use it on this card.', 'showcase'],
    ['.sf-faces-make', 'Give this card a back face, for transform and other double-faced cards. Both faces are saved in one card.', 'two-sided'],
    ['.sf-face-switch', 'Switch between the front and back face of this two-sided card.', 'two-sided'],
    ['.sf-faces-row', 'Which face you are editing.', 'two-sided', /^Editing/],
    ['.sf-faces-row', 'Frame colour for this face. "Match mana cost" follows the front\'s mana cost; pick colours by hand for back faces.', 'two-sided', /^Frame colou?r/],
    ['.sf-faces-row', 'The frame\'s kind: normal, artifact, vehicle or land, or worked out from the type line.', 'two-sided', /^Frame kind/],
    ['.sf-faces-row', 'Colour indicator dots beside the type line, used on back faces that have no mana cost.', 'two-sided', /^Colou?r pips/],
    ['.sf-faces-row', 'The symbol in the top-left corner that shows which face this is (sun and moon, compass, and so on). Applies to both faces.', 'two-sided', /^Transform icon/],
    ['.sf-faces-row', 'The frame style for both faces: regular, borderless (art fills the whole card), extended art (art runs edge to edge behind the name), Nyx or snow. Changing it refits the art and text colours on both faces.', 'two-sided', /^Frame style/],
    ['[data-two-sided="borderless"]', 'Starts a two-sided card with borderless frames on both faces: art fills the whole card, with floating legend crowns, transform icons and the back face\'s P/T on the front. Switch faces with Front and Back above the card.', 'two-sided'],
    ['[data-two-sided="extended"]', 'Starts a two-sided card with extended-art frames on both faces, transform icons and the back face\'s P/T on the front. Switch faces with Front and Back above the card.', 'two-sided'],
    ['[data-two-sided]', 'Starts a two-sided (transform) card with matching frames on both faces, transform icons and the back face\'s P/T on the front. Switch faces with Front and Back above the card.', 'two-sided'],
    ['.sf-faces-off', 'Turn this back into a one-sided card. The back face is deleted.', 'two-sided'],
    // ---- Card Conjurer: text tab
    ['#text-options', 'The card\'s text boxes. Tap one (Title, Type, Rules, Power/Toughness...) to edit it below.', 'text'],
    ['#text-editor', 'The text of the chosen box. Use the buttons under it, or codes like {w} for white mana, {t} for tap and {i}...{/i} for italics.', 'text'],
    ['button[onclick*="toggleTextTag(\'i\')"]', 'Italic: wraps the selected text in {i}...{/i}.', 'text'],
    ['button[onclick*="toggleTextTag(\'bold\')"]', 'Bold: wraps the selected text in {bold}...{/bold}.', 'text'],
    ['button[onclick*="textboxEditor"]', 'Move or resize the chosen text box (position, width, height).', 'text'],
    ['#text-editor-font-size', 'Make this text box\'s font bigger or smaller (in pixels, 0 is normal). Text can only grow as big as fits its box (long text shrinks to fit on its own), and a note tells you when it is already there.', 'text'],
    ['label:has(>#hide-reminder-text)', 'Hide all reminder text (anything in brackets) without deleting it.', 'text'],
    ['label:has(>#italicize-reminder-text)', 'Put text in brackets in italics automatically, like real reminder text.', 'text'],
    // ---- Settings > Sync
    ['.sf-sync-row', 'Sync keeps your cards, collections, decks, templates, frame styles and fonts the same on your phone and PC, through a private repository in your own GitHub account. Off until you connect it.', 'sync'],
    ['.sf-sync-gh-new', 'Opens GitHub with a new private repository called spellforge-sync ready to create. Only needed once, on your first device.', 'sync'],
    ['.sf-sync-gh-key', 'Opens GitHub to make a key for this device. Pick "Only select repositories" and spellforge-sync; the rest is filled in. Copy the key it shows.', 'sync'],
    ['.sf-sync-key', 'Paste the key from GitHub here. It stays on this device and can only reach the repository you gave it.', 'sync'],
    ['.sf-sync-repo', 'The private repository that holds your synced cards. Must be the same on every device.', 'sync'],
    ['.sf-sync-device', 'A name for this device. When a card changed on both devices, the older version is kept as a copy named after the device, like "Bolt (Phone copy)".', 'sync'],
    ['.sf-sync-connect', 'Checks the key and repository (it must be private), then syncs for the first time.', 'sync'],
    ['.sf-sync-now', 'Sync right now: send this device\'s changes and bring in the other device\'s.', 'sync'],
    ['label:has(>.sf-sync-auto)', 'Sync by itself when Spellforge opens, when you come back to Home, and every few minutes while Home is open. Never while you are editing a card.', 'sync'],
    ['.sf-sync-rename', 'Change the name this device uses for copies made when a card changed on both devices.', 'sync'],
    ['.sf-sync-off', 'Stop syncing on this device and remove its key. Your cards stay here and in the repository; other devices keep syncing.', 'sync'],
    ['.sf-d-frames-import', 'Add your own frame styles: pick a frames zip (one folder per style with frame.png and pt.png) or a single frame PNG. They show up under My frames here and in the editor.', 'frames'],
    ['.sf-fonts-import', 'Add your own font: pick .ttf, .otf, .woff or .woff2 files, or a zip with them. It stays on this device (Sync copies it to your other devices) and shows in the font lists here.', 'text'],
    ['.sf-fonts-box', 'Which text box the Font list sets: the name, type line, rules, P/T and so on. It follows the box you pick under Select a text area.', 'text'],
    ['.sf-fonts-select', 'The font for the text box chosen beside it. "Frame\'s own font" goes back to the frame\'s normal font. {i} and {bold} still switch to the italic and bold styles of your font.', 'text'],
    ['.sf-fonts-whole', 'Use one of your fonts on every text box at once: bold for the name and P/T, medium for the type line, regular for the rules. Or put every box back to the frame\'s fonts.', 'text'],
    ['.sf-fonts-manage > summary', 'Fonts you imported. They stay saved in Spellforge for every card; pick one in the font list above. Open this only to delete a font from the app.', 'text'],
    ['.sf-fonts-del', 'Deletes this font from Spellforge on this device (you would need to import it again). To stop using it on this card, pick "Frame\'s own font" instead.', 'text'],
    ['label:has(>#sf-engrave)', 'Makes the words look carved into the frame, with a shadow at the top of each letter and a light edge under it. Looks best on stone or metal frames. Mana symbols stay as they are.', 'text'],
    ['button[onclick*="addTextbox"]', 'Add an extra text box of this kind to the card.', 'text'],
    // ---- Card Conjurer: art tab
    ['input[oninput*="uploadArt"]', 'Choose a picture from this device for the card\'s art.', 'art'],
    ['input[onchange*="uploadArt"]', 'Paste a web link to a picture for the art.', 'art'],
    ['label:has(>#art-update-autofit)', 'Fit new art to the art window automatically when you set it.', 'art'],
    ['button[onclick*="pasteArt"]', 'Use a picture you copied (for example from a website or ChatGPT) as the art.', 'art'],
    ['#art-name', 'Type a real card\'s name to use its art (from Scryfall). Needs a connection.', 'art'],
    ['#art-index', 'Choose which printing\'s art to use when a card has several.', 'art'],
    ['#art-artist', 'The artist\'s name. It is printed in the collector line at the bottom.', 'art'],
    ['.sf-field:has(>#art-x), .sf-field:has(>#art-y)', 'Art position in pixels. Dragging the card does the same thing.', 'art'],
    ['.sf-field:has(>#art-zoom)', 'Art size in percent. Scrolling or pinching on the card does the same.', 'art'],
    ['.sf-field:has(>#art-rotate)', 'Turn the art by this many degrees.', 'art'],
    ['button[onclick*="autoFitArt"]', 'Fit the art to fill the art window again.', 'art'],
    ['label:has(>#art-preserve-position)', 'Keep the art where you put it when you change the frame (otherwise it is refitted).', 'art'],
    ['label:has(>#grayscale-art)', 'Show the art in black and white.', 'art'],
    ['button[onclick*="uploadArt(blank"]', 'Remove the art, leaving the art window empty.', 'art'],
    // ---- Card Conjurer: set symbol tab
    ['input[oninput*="uploadSetSymbol"]', 'Use your own picture as the set symbol.', 'symbols'],
    ['input[onchange*="uploadSetSymbol"]', 'Paste a web link to a set symbol picture.', 'symbols'],
    ['.sf-field:has(>#set-symbol-code), #set-symbol-code', 'A real set\'s code (like MOM or DMU) loads that set\'s symbol.', 'symbols'],
    ['.sf-field:has(>#set-symbol-rarity), #set-symbol-rarity', 'Rarity colour: c common (black), u uncommon (silver), r rare (gold), m mythic (orange), and others like s special.', 'symbols'],
    ['#set-symbol-source', 'Where set symbols are loaded from. If one looks wrong or is missing, try another source.', 'symbols'],
    ['.sf-field:has(>#setSymbol-x), .sf-field:has(>#setSymbol-y), .sf-field:has(>#setSymbol-zoom)', 'Set symbol position and size.', 'symbols'],
    ['button[onclick*="resetSetSymbol"]', 'Put the set symbol back in its normal spot and size.', 'symbols'],
    ['button[onclick*="uploadSetSymbol(blank"]', 'Remove the set symbol.', 'symbols'],
    ['label:has(>#drag-target-setSymbol)', 'While ticked, dragging on the card moves the set symbol instead of the art.', 'symbols'],
    ['label:has(>#lockSetSymbolCode)', 'Keep this set code for new cards too, so a whole set gets the same symbol.', 'sets'],
    ['label:has(>#lockSetSymbolURL)', 'Keep this set symbol picture for new cards too.', 'sets'],
    // ---- Card Conjurer: watermark tab
    ['input[oninput*="uploadWatermark"]', 'Use your own picture as the watermark.', 'symbols'],
    ['input[onchange*="uploadWatermark"]', 'Paste a web link to a watermark picture.', 'symbols'],
    ['input[onchange*="getSetSymbolWatermark(this.value)"]', 'Type a set code to use that set\'s symbol as a watermark.', 'symbols'],
    ['select[onchange*="getSetSymbolWatermark"]', 'Watermarks from the game\'s lore: guilds, clans, factions and more.', 'symbols'],
    ['#watermark-left, #watermark-right', 'Watermark colour for the left and right half. Two colours make a split watermark.', 'symbols'],
    ['input[type="color"][onchange*="watermark"]', 'Pick any colour for that half of the watermark.', 'symbols'],
    ['.sf-field:has(>#watermark-opacity), #watermark-opacity', 'How strong the watermark is (0 to 100). Real cards are faint, around 30 to 40.', 'symbols'],
    ['.sf-field:has(>#watermark-x), .sf-field:has(>#watermark-y), .sf-field:has(>#watermark-zoom)', 'Watermark position and size.', 'symbols'],
    ['button[onclick*="resetWatermark"]', 'Put the watermark back in the middle of the rules box.', 'symbols'],
    ['button[onclick*="uploadWatermark(blank"]', 'Remove the watermark.', 'symbols'],
    // ---- Card Conjurer: collector tab
    ['.sf-field:has(>#info-number)', 'Collector number, like 042. Sets > Number cards fills it in for a whole set.', 'sets'],
    ['.sf-field:has(>#info-rarity)', 'Rarity letter on the collector line: C, U, R, M (or P for promo, L for land).', 'symbols'],
    ['.sf-field:has(>#info-note)', 'A short extra note on the collector line.', 'symbols'],
    ['.sf-field:has(>#info-set)', 'Set code on the collector line, like SOW.', 'sets'],
    ['.sf-field:has(>#info-language)', 'Language code on the collector line, like EN.', 'symbols'],
    ['.sf-field:has(>#info-artist)', 'Artist name. Same as the artist box on the Art tab.', 'art'],
    ['.sf-field:has(>#info-year)', 'Copyright year in the small print.', 'symbols'],
    ['label:has(>#enableImportCollectorInfo)', 'When importing a real card, also take its collector number, rarity and set.', 'real-cards'],
    ['label:has(>#enableNewCollectorStyle)', 'Use the newer collector line layout (Phyrexia: All Will Be One onwards).', 'symbols'],
    ['label:has(>#enableCollectorInfo)', 'Show the collector line. Untick to hide it.', 'symbols'],
    ['#serial-number, #serial-total', 'Serial number, like 001 / 500, as on serialized cards. Leave both empty to hide it.', 'symbols'],
    ['.sf-field:has(>#serial-x), .sf-field:has(>#serial-y), .sf-field:has(>#serial-scale)', 'Where the serial number sits and how big it is.', 'symbols'],
    ['button[onclick*="resetSerial"]', 'Put the serial number back in its usual spot.', 'symbols'],
    ['button[onclick*="toggleStarDot"]', 'Switch the separator between a star (foil cards) and a dot (regular cards).', 'symbols'],
    ['button[onclick*="setDefaultCollector"]', 'Remember this collector info for new cards.', 'symbols'],
    ['button[onclick*="removeDefaultCollector"]', 'Forget the remembered collector info.', 'symbols'],
    // ---- Card Conjurer: import tab
    ['#import-name', 'Type a real card\'s name to load it: frame, text, art and all. Needs a connection.', 'real-cards'],
    ['label:has(>#importAllPrints)', 'List every printing of the card, not just one, so you can pick a specific version.', 'real-cards'],
    ['#import-index', 'Pick which printing to load.', 'real-cards'],
    ['#import-language', 'Load the card in another language where one exists.', 'real-cards'],
    ['button[onclick*="pasteCardText"]', 'Paste a card\'s full text (name, cost, type, rules, P/T) copied from a website, and it is filled in for you.', 'real-cards'],
    ['button[onclick*="saveCard()"]', 'Save this card to your library (same as Save in the top bar).', 'library'],
    ['#load-card-options', 'Open a card saved in your library.', 'library'],
    ['button[onclick*="deleteCard()"]', 'Delete the card picked above from your library.', 'library'],
    ['button[onclick*="downloadSavedCards"]', 'Save every library card into one Card Conjurer file, as a backup.', 'library'],
    ['button[onclick*="bulkDownloadZip"]', 'Make a picture of every saved card, in one zip. Can take a while.', 'library'],
    ['input[oninput*="uploadSavedCards"]', 'Bring back cards from a Card Conjurer cards file.', 'library'],
    ['button[onclick*="deleteSavedCards"]', 'Delete every card in your library. Cannot be undone.', 'library'],
    // ---- editor library drawer
    ['.sf-gallery .sf-search', 'Search your saved cards by name.', 'library'],
    ['.sf-lib-sort', 'Sort by most recent, A to Z, or set order (collector numbers).', 'library'],
    ['.sf-lib-sets', 'Show one set or deck at a time.', 'sets'],
    // ---- TTS, print, set and deck dialogs
    ['.sf-tts-deck label:has([data-side])', 'Adds the sideboard as its own pile next to the deck. The maybeboard is never exported.', 'tts'],
    ['.sf-tts-piles', 'The piles that land on the table: the commander face up, the deck, and the sideboard if ticked.', 'tts'],
    ['.sf-tts-list-ro', 'Every card going to Tabletop Simulator, with its own art. Change the deck itself on its deck page.', 'tts'],
    ['.sf-tts-deck label:has([data-part="object"])', 'A Saved Object file plus its pictures and a Windows installer that copies them into place, so the deck shows up under Objects > Saved Objects.', 'tts'],
    ['.sf-tts-deck label:has([data-part="sheets"])', 'Deck sheet pictures for Objects > Components > Custom > Deck, one set per pile, with the numbers to type.', 'tts'],
    ['.sf-tts-deck label:has([data-part="singles"])', 'One picture per card face, for Custom Card or tools that take a list of card pictures.', 'tts'],
    ['.sf-tts [data-all]', 'Add every card in the list (one copy each).', 'tts'],
    ['.sf-tts [data-none]', 'Take every card out of the deck.', 'tts'],
    ['.sf-tts-list', 'Tap a card to add it; use + and - for more copies.', 'tts'],
    ['.sf-tts [data-back-magic]', 'Use the real Magic card back.', 'tts'],
    ['.sf-tts [data-back-default]', 'Use Card Conjurer\'s plain frame back.', 'tts'],
    ['.sf-tts [data-back-upload]', 'Use your own picture as the card back.', 'tts'],
    ['.sf-tts-name', 'The deck\'s name in Tabletop Simulator\'s Saved Objects.', 'tts'],
    ['.sf-tts label:has(input[value="object"])', 'Puts the deck straight into Tabletop Simulator: Objects > Saved Objects > Spellforge, every card named.', 'tts'],
    ['.sf-tts label:has(input[value="zip"])', 'A zip with the deck sheets and step-by-step instructions, for loading by hand or sending to a friend.', 'tts'],
    ['.sf-tts label:has(input[value="standard"])', 'Smaller sheets: quick to upload and fine for play.', 'tts'],
    ['.sf-tts label:has(input[value="sharp"])', 'Bigger sheets: crisp when you zoom in on a card, slower to upload.', 'tts'],
    ['.sf-tts label:has(input[name="sf-paper"])', 'Paper size of your printer. Cards are always real size (63 x 88 mm).', 'print'],
    ['.sf-tts label:has(input[name="sf-cut"])', 'Short lines in the margins at every card edge, to line up a ruler or paper cutter.', 'print'],
    ['.sf-tts [data-make]', 'Make it from the cards you picked.', 'tts'],
    ['.sf-set-dialog:not(.sf-deck-dialog) .sf-set-f:has([data-k="name"])', 'The set\'s name. Only you see it, in the Library and Sets.', 'sets'],
    ['.sf-set-f:has([data-k="code"])', 'Up to 5 letters printed on each card\'s collector line, like SOW.', 'sets'],
    ['.sf-set-sym label:has(input[value="none"])', 'Each card keeps the set symbol it already has.', 'sets'],
    ['.sf-set-sym label:has(input[value="code"])', 'Use a real set\'s symbol by its code (like MOM) on every card in the set.', 'sets'],
    ['.sf-set-sym label:has(input[value="image"])', 'Use your own picture as the set symbol, coloured by each card\'s rarity.', 'sets'],
    ['.sf-set-check:has([data-k="total"])', 'Print numbers as 001/120 instead of just 001.', 'sets'],
    ['.sf-deck-dialog .sf-set-f:has([data-k="name"])', 'Name for the deck. It shows as a deck chip in the Library.', 'real-cards'],
    ['.sf-set-f:has([data-k="list"])', 'One card per line, like "4 Lightning Bolt". Lists from Arena, Moxfield, Archidekt and MTGO all work. Set codes in brackets pick a printing.', 'real-cards'],
    ['.sf-set-f:has([data-k="frame"])', 'The frame style every card in the deck gets. You can change any card later.', 'real-cards'],
    ['.sf-set-check:has([data-k="keep"])', 'Cards you already have with the same name are kept, with your art and edits, instead of being replaced.', 'real-cards'],
    ['.sf-deck-dialog [data-ok]', 'Look up every card and build it in your library. Needs a connection.', 'real-cards'],
    // ---- dashboard: navigation and Home
    ['.sf-d-tab[data-tab="home"]', 'Home: new card, recent work, collections and studio tools.', 'start'],
    ['.sf-d-tab[data-tab="library"]', 'Library: every card you have saved, with search and filters.', 'library'],
    ['.sf-d-tab[data-tab="create"]', 'Create: blank card, templates, frame library, import, duplicate or a deck list.', 'first-card'],
    ['.sf-d-tab[data-tab="sets"]', 'Sets: your collections of custom cards.', 'sets'],
    ['.sf-d-tab[data-tab="decks"]', 'Decks: build decks from your cards, see their mana curve and colors, and send them to Tabletop Simulator.', 'real-cards'],
    ['.sf-d-tab[data-tab="settings"]', 'Settings, offline files, and Help and tutorials.', 'start'],
    ['.sf-d-hero [aria-label="Settings"]', 'Settings, offline files, and Help and tutorials.', 'start'],
    ['.sf-d-tile-main', 'Open the editor with a clean regular card.', 'first-card'],
    ['.sf-d-tile[aria-label^="Import card"]', 'Open .sfcard files (cards shared by a friend, or your backups) into your library.', 'library'],
    ['.sf-d-tile[aria-label^="Templates"]', 'Start from a card type or layout (saga, planeswalker, token, battle...) or one of your own templates.', 'first-card'],
    ['.sf-d-continue', 'Go back to the card you were editing but had not saved.', 'library'],
    ['.sf-d-stat', 'Open this part of your studio.'],
    ['.sf-d-searchwrap', 'Search cards, collections and templates all at once.', 'start'],
    ['.sf-d-toolrow', 'Every frame style. Star the ones you use most; tap one to start a card with it.', 'frames', /^Frame library/],
    ['.sf-d-toolrow', 'Cards and frames you starred.', 'library', /^Favorites/],
    ['.sf-d-toolrow', 'Pictures, card files, decks and print sheets you made recently.', 'library', /^Recent exports/],
    ['.sf-d-toolrow', 'Card Conjurer\'s frames, symbols and fonts on this device, so cards draw without a connection.', 'offline', /^Offline/],
    ['.sf-d-coll-new, [aria-label="New collection"]', 'Make a new collection (a set) to group cards, give them a set code and number them.', 'sets'],
    ['.sf-d-coll', 'Open this collection.', 'sets'],
    ['.sf-d-resume', 'Open this card in the editor.'],
    ['.sf-d-more', 'More: rename, duplicate, favorite, move to a collection, save as template, export, or delete.', 'library'],
    ['.sf-d-close-home', 'Back to the card open in the editor (Esc).'],
    // ---- dashboard: Library
    ['.sf-d-searchbox-sm', 'Search your cards by name, type line or collection.', 'library'],
    ['select.sf-d-chip[aria-label="Sort"]', 'Sort by last edited, name or date created.', 'library'],
    ['select.sf-d-chip[aria-label="Collection"]', 'Show only one collection, or cards not in any.', 'sets'],
    ['select.sf-d-chip[aria-label="Color"]', 'Show only cards of one colour.', 'library'],
    ['select.sf-d-chip[aria-label="Card type"]', 'Show only one card type (creature, instant, land...).', 'library'],
    ['select.sf-d-chip[aria-label="Rarity"]', 'Show only one rarity.', 'library'],
    ['button.sf-d-chip[aria-pressed]', 'Show only your favorite cards.', 'library'],
    ['[aria-label="Import .sfcard"]', 'Open .sfcard files into your library.', 'library'],
    ['[aria-label="Show as list"], [aria-label="Show as grid"]', 'Switch between a picture grid and a compact list.', 'library'],
    ['.sf-x-selbtn', 'Select several cards to favorite, move, export or delete them together. Long-press or right-click a card does the same.', 'library'],
    ['[aria-label="Select all shown"]', 'Select every card the filters show.', 'library'],
    // ---- dashboard: deck overview (src/ui/deck-stats.js)
    ['.sf-k-tile:not(.sf-k-new)', 'Open this deck: its overview, the card list, and Print or Tabletop Simulator. Right-click for more.', 'real-cards'],
    ['.sf-k-new, [aria-label="New deck"]', 'Start a new deck from the cards in your library.', 'real-cards'],
    ['.sf-k-step', 'One more or one fewer copy of this card.', 'real-cards'],
    ['.sf-k-name', 'Show this card bigger, with Edit and More.', 'real-cards'],
    ['.sf-k-row .sf-d-icon', 'More: move to the sideboard, maybeboard or commander, use as the deck cover, open in the editor, or remove.', 'real-cards'],
    ['.sf-k-bar select', 'Group the list by card type, mana value or color.', 'real-cards'],
    ['.sf-k-addtabs button', 'Tap cards to add copies, or paste a list of names ("4 Shadow Soldier"; lines under Sideboard go there).', 'real-cards'],
    ['.sf-ds-col', 'Mana value column: how many nonland cards cost this much, permanents (light) on top of spells (dark). Tap to list just these cards and see your chance to have the lands to cast them on curve. Tap again to show all.', 'real-cards'],
    ['.sf-ds-crow', 'Share of the mana symbols in your costs that are this colour, and how many cards are this colour. Tap to list just these cards; tap again to show all.', 'real-cards'],
    ['.sf-ds-seg button', 'Colour the curve by card type (permanents and spells) or by card colour (gold is multicolour). Spellforge remembers your pick.', 'real-cards'],
    ['.sf-ds-clear', 'Clear the filter and show every card in the deck again.', 'real-cards'],
    ['.sf-ds-k-avg', 'Average mana value of the nonland cards in the main deck and commander.', 'real-cards'],
    ['.sf-ds-k-colors', 'The colours that appear in this deck\'s mana costs.', 'real-cards'],
    ['.sf-ds-k-lands, .sf-ds-k-cards', 'Counts for the main deck and commander. The sideboard and maybeboard are not counted.', 'real-cards'],
    ['[aria-label="Done selecting"]', 'Stop selecting.', 'library'],
    ['.sf-x-selact', 'Favorite (or unfavorite) the selected cards.', 'library', /^(Un)?[Ff]avorite/],
    ['.sf-x-selact', 'Put the selected cards in a collection.', 'sets', /^Collection/],
    ['.sf-x-selact', 'Save the selected cards as one zip of .sfcard files.', 'library', /^Export/],
    ['.sf-x-selact', 'Delete the selected cards.', 'library', /^Delete/],
    ['.sf-d-note .sf-d-btn', 'Draw the missing preview pictures now.', 'library', /^Make previews/],
    // ---- dashboard: Create, collections, exports, settings
    ['.sf-d-createrow', 'A clean regular card, ready for your name, text and art.', 'first-card', /^Blank card/],
    ['.sf-d-createrow', 'Every card type and layout, plus templates you saved.', 'first-card', /^Templates/],
    ['.sf-d-createrow', 'Pick a frame style first, then fill it in.', 'frames', /^Frame library/],
    ['.sf-d-createrow', 'Open .sfcard files into your library.', 'library', /^Import/],
    ['.sf-d-createrow', 'Start a new card from a copy of one of yours.', 'library', /^Duplicate/],
    ['.sf-d-createrow', 'Paste a deck list; every card is built with its real text and art, ready for your own art, printing or Tabletop Simulator.', 'real-cards', /^Deck list/],
    ['[aria-label="Collection actions"]', 'Edit the name, code, symbol and cover; print, Tabletop Simulator, export or delete.', 'sets'],
    ['.sf-d-btnrow .sf-d-btn', 'Start a new card that belongs to this collection.', 'sets', /^New card here/],
    ['.sf-d-btnrow .sf-d-btn', 'Move saved cards into this collection.', 'sets', /^Add cards/],
    ['.sf-d-btnrow .sf-d-btn', 'Give every card the set code, set symbol and a collector number (001, 002...) in set order: white, blue, black, red, green, multicolour, colourless, lands, tokens.', 'sets', /^Number cards/],
    ['.sf-d-btnrow .sf-d-btn', 'Save every card in this collection as one zip of .sfcard files.', 'library', /^Export/],
    ['[aria-label="Clear export history"]', 'Clear this list. The exported files are not touched.', 'library'],
    ['input[aria-label="Larger text"]', 'Bigger text across Spellforge.'],
    ['input[aria-label="Reduce motion"]', 'Turn off animations.'],
    ['select[aria-label="Library view"]', 'Grid with pictures, or a compact list.', 'library'],
    ['input[aria-label="Show help tips"]', 'Hints like this one, and the small i buttons beside headings.'],
    ['[aria-label$=" download"]', 'Download this pack now so its frames work without a connection. Packs overlap: Everything includes the other two.', 'offline'],
  ];
  // Spellforge's own editor (test build) keeps the old handler words on controls that use real
  // listeners as data-onclick / data-oninput / data-onchange; the same hints apply to those.
  for (const r of RULES) {
    const alt = r[0].replace(/\[on(click|input|change)\*=/g, '[data-on$1*=');
    if (alt !== r[0]) r[0] = `${r[0]}, ${alt}`;
  }

  // Captions that get a small "i" button. [selector, hint, topic, text test]
  const CAPTION_SEL = '.sf-app h5.input-description, .sf-faces-label, .sf-d-group-h, .sf-d-sechead h2, .sf-tts-opts h3, .sf-ds-h > b';
  const CAPTIONS = [
    [/^Select a Frame Group/, 'Pick a frame group and pack (or search), then Load Frame Version so the text boxes and art window match. Auto load does that for you.', 'frames'],
    [/^Select a Frame Image and a Mask/, 'Frames are built from layers. Pick a frame image and a mask (the part of the card it covers), then Add Frame to Card. Real cards stack several layers.', 'frames'],
    [/^Drag to reorder/, 'Your frame layers, top first. Drag to reorder; tap a layer to change its opacity, position, size or colour.', 'frames'],
    [/^Upload custom frame/, 'Add your own frame pictures. For a full frame style with masks, use My frames instead.', 'showcase'],
    [/^Automatically load Frame Version/, 'With Auto load ticked, picking a pack also loads its frame version (text boxes and art window).', 'frames'],
    [/^Rounded Corners/, 'Round the corners in exported pictures like a real card, or untick for square corners.', 'print'],
    [/^Show guidelines/, 'Guide boxes for the text, art, watermark and set symbol while you line things up.', 'art'],
    [/^Highlight transparencies/, 'Fills see-through parts of the card with colour so gaps in the frame stand out.', 'frames'],
    [/^Make the art grayscale/, 'Shows the art in black and white.', 'art'],
    [/^Enable importing collector/, 'When you import a real card, also take its collector number, rarity and set.', 'real-cards'],
    [/^Automatically update frame/, 'Auto frame picks the frame colours from the mana cost and type line as you type. Set it to Disabled to keep a hand-made frame.', 'frames'],
    [/^My frames/, 'Frame styles you imported, like GPT showcase frames. Import the kit zip once, then tap a style to use it.', 'showcase'],
    [/^Two-sided card/, 'Transform and other double-faced cards: both faces live in one card and export together.', 'two-sided'],
    [/^Select a text area/, 'Each card has several text boxes. Tap one to edit it. Card types add their own (loyalty, chapters, levels).', 'text'],
    [/^Enter card text/, 'Type the text for the chosen box. Codes like {w} {t} {i}...{/i} add symbols and styles; the buttons below insert them for you. "Text code reference" below lists every code.', 'text'],
    [/^Edit the placement/, 'Move or resize the chosen text box, or change its font size.', 'text'],
    [/^Adjust font size/, 'Bigger or smaller text for the chosen box, in pixels. 0 is the frame\'s normal size.', 'text'],
    [/^Add a textbox/, 'Extra text boxes: nickname, a power/toughness box, or a date stamp.', 'text'],
    [/^Choose\/upload your art/, 'Pick a picture from this device, paste a link, or paste a copied picture. Then drag and zoom it on the card.', 'art'],
    [/^Or enter a card name/, 'Use a real card\'s art by typing its name.', 'art'],
    [/^Select a specific card art/, 'Pick which printing\'s art to use.', 'art'],
    [/^And credit the artist/, 'The artist name printed at the bottom of the card.', 'art'],
    [/^Position\/scale your art/, 'Exact art position, size and rotation. Dragging and pinching on the card change the same numbers.', 'art'],
    [/^Choose\/upload your set symbol/, 'Your own set symbol picture, or a real set\'s symbol by code below.', 'symbols'],
    [/^Or enter a set code/, 'A real set\'s code (like MOM) and a rarity letter (c, u, r, m) load that symbol in the rarity colour.', 'symbols'],
    [/^Load set symbols from/, 'Where symbols come from. Try another source if one is missing.', 'symbols'],
    [/^Position\/scale your Set Symbol/, 'Exact set symbol position and size.', 'symbols'],
    [/^Choose\/upload your watermark/, 'Your own picture, a link, a set code, or a lore watermark from the list.', 'symbols'],
    [/^Select lore-based/, 'Guild, clan and faction watermarks.', 'symbols'],
    [/^Select watermark colou?rs/, 'Colour of the watermark\'s left and right half. Match the card\'s colours.', 'symbols'],
    [/^Or choose them manually/, 'Any colour you like for each half.', 'symbols'],
    [/^And enter an opacity/, 'How strong the watermark is, 0 to 100.', 'symbols'],
    [/^Position\/scale your watermark/, 'Exact watermark position and size.', 'symbols'],
    [/^Enter the card number/, 'The collector line: number, rarity, set code, language, artist and year. Sets > Number cards fills these in for a whole set.', 'sets'],
    [/^Serial Number/, 'A serial number like 001/500, as on serialized cards. Leave both empty to hide it.', 'symbols'],
    [/^Import a real card/, 'Load a real card by name, with its frame, text and art, then make it your own.', 'real-cards'],
    [/^Paste full text/, 'Paste a whole card\'s text and it is split into the right boxes.', 'real-cards'],
    [/^Save your current card/, 'Saves to your Spellforge library (same as Save in the top bar).', 'library'],
    [/^Load a saved card/, 'Open a card from your library. The Library button in the top bar has pictures and search.', 'library'],
    [/^Frame colou?r/, 'Frame colour for this face. Back faces have no mana cost, so pick it here.', 'two-sided'],
    [/^Frame kind/, 'Normal, artifact, vehicle or land frame, or worked out from the type line.', 'two-sided'],
    [/^Colou?r pips/, 'Colour indicator dots for faces without a mana cost.', 'two-sided'],
    [/^Transform icon/, 'The corner symbol that marks front and back.', 'two-sided'],
    [/Two-sided cards$/, 'Cards with a front and a back (transform), ready made: regular, borderless, extended art and Nyx, with matching frames and icons on both faces.', 'two-sided'],
    // dashboard section and group headings
    [/^Recent projects/, 'Your last edited cards. Tap one to keep editing.', 'library'],
    [/^Your collections/, 'Collections group cards into a set with a code, symbol and numbers.', 'sets'],
    [/^Studio tools/, 'Frames, favorites, recent exports and offline files.', 'start'],
    [/^Decks/, 'Decks you made from a deck list. Print them or send them to Tabletop Simulator with the right number of copies.', 'real-cards'],
    [/^Mana curve$/, 'How many nonland cards you have at each mana value. Lands are left out. Tap a bar to list those cards, and switch Type or Color to see the bars split by permanents and spells or by colour.', 'real-cards'],
    [/^Colors$/, 'Outer ring: the coloured mana symbols in your costs (hybrid symbols count for both colours). Inner ring: the colours your lands make. Tap a colour to list those cards.', 'real-cards'],
    [/^Card types$/, 'How many cards of each type are in the main deck and commander, plus the deck\'s average and total mana value.', 'real-cards'],
    [/^My templates/, 'Designs you saved with "Save as template". A template starts a new, separate card.', 'first-card'],
    [/^My frames/, 'Frame styles you imported in the editor (Frame tab > My frames).', 'showcase'],
    [/^Help/, 'Guides for every feature, and the switch for these tips.'],
    [/^Offline and storage/, 'Card Conjurer\'s files on this device, and how much space they use.', 'offline'],
    [/^Appearance/, 'Text size, motion and how the Library looks.'],
    [/^This (phone|PC)/, 'Where your cards are kept on this device.', 'library'],
    // TTS and print dialog option groups
    [/^Card back/, 'The back every card shows in Tabletop Simulator.', 'tts'],
    [/^Send to/, 'Straight into Tabletop Simulator\'s Saved Objects, or a zip to load by hand.', 'tts'],
    [/^(In the zip|Zip file with)/, 'Every way of loading cards into Tabletop Simulator, in one zip. Untick what you do not need.', 'tts'],
    [/^Picture quality/, 'Sharper sheets look better zoomed in but take longer to upload.', 'tts'],
    [/^Paper/, 'Your paper size. Cards always print real size; print at 100% (actual size).', 'print'],
    [/^Cutting/, 'Cut marks help you line up a ruler or paper cutter.', 'print'],
  ];

  // Screen explanations for the dashboard page title (by route).
  const SCREENS = {
    library: ['Every card you have saved. Search, filter by collection, colour, type or rarity, and tap ⋮ on a card for more. Long-press (or right-click) a card to select several.', 'library'],
    create: ['Ways to start a card: blank, a template, a frame, a file, a copy of one of yours, or a whole deck list.', 'first-card'],
    templates: ['Card types and layouts. A template starts a new, separate card, so the template itself never changes.', 'first-card'],
    frames: ['Every frame style. Tap one to start a card with it; star the ones you use most.', 'frames'],
    favorites: ['Cards and frames you starred.', 'library'],
    sets: ['Collections group cards into a set: one set code, symbol and collector numbers. Decks from deck lists show here too.', 'sets'],
    set: ['This collection\'s cards. Number cards gives them the set code, symbol and numbers in set order.', 'sets'],
    exports: ['Pictures, card files, decks and print sheets you made recently.', 'library'],
    settings: ['Sync, display options, offline files, and Help and tutorials.', 'start'],
    sync: ['Keep your cards the same on your phone and PC through a private repository in your own GitHub account. Off until you connect it on a device.', 'sync'],
    offline: ['Card Conjurer\'s frames, symbols and fonts. Once they are on this device, cards draw without a connection.', 'offline'],
    help: ['Guides for every part of Spellforge. Tips also appear when you rest the mouse on a control, or press and hold it on a phone.', 'start'],
  };

  // ------------------------------------------------------------------ the guide
  const GUIDE = [
    {
      id: 'start', title: 'Getting around', sum: 'Home, the five tabs, the editor and how tips work',
      body: `<p>Spellforge has two parts: <b>Home</b> (your studio) and the <b>editor</b> (where a card is made).</p>
<ul><li><b>Home</b>: start a card, see recent work, collections and studio tools. The search box finds cards, collections and templates.</li>
<li><b>Library</b>: every saved card. <b>Create</b>: every way to start a card. <b>Sets</b>: collections and decks. <b>Settings</b>: options, offline files and this guide.</li>
<li>The <b>editor</b> has the card on one side and tabs on the other: Frame, Text, Art, Set symbol, Watermark, Collector and Import. Card types like sagas and planeswalkers add their own tab.</li>
<li>On a PC, Home and the editor are one window: the house button opens Home, <b>Editor</b> (or Esc) goes back.</li></ul>
<h4>Tips</h4><ul><li>On a PC, rest the mouse on any button or option for a moment.</li><li>On a phone, press and hold a button or option, or tap a small <span class="sf-help-i sf-help-i-demo" aria-hidden="true">i</span> beside a heading.</li><li>Turn tips off with <b>Show help tips</b> at the top of this page.</li></ul>`,
    },
    {
      id: 'first-card', title: 'Make your first card', sum: 'From a blank card to a finished picture',
      body: `<ol><li>Tap <b>New card</b> on Home (or pick a layout in <b>Templates</b>: creature, saga, planeswalker, token, battle...).</li>
<li><b>Text</b> tab: tap <b>Title</b> and type the name, then <b>Mana Cost</b> (for example <code>{2}{r}{r}</code>), <b>Type</b> and <b>Rules</b>. Creatures also have <b>Power/Toughness</b>. With auto frame on, the frame colour follows the mana cost.</li>
<li><b>Art</b> tab: choose a picture, then drag it on the card to move it and scroll or pinch to zoom. Add the artist's name.</li>
<li><b>Set symbol</b> and <b>Collector</b> tabs: a set code and rarity, and the small print at the bottom.</li>
<li>Press <b>Save</b>. The card is now in your Library with a preview.</li>
<li><b>Export</b> > <b>Export PNG</b> for a full-size picture, or make a Tabletop Simulator deck or print sheet.</li></ol>
<p>Undo and Redo in the top bar step through your changes. Starting a new card does not save the old one, so save first.</p>`,
    },
    {
      id: 'text', title: 'Text, symbols and reminder text', sum: 'Mana symbols, italics, flavor text, fonts and font size',
      body: `<ul><li>Pick a box under <b>Select a text area</b>, then type. The buttons under the text box insert mana and tap symbols at the cursor.</li>
<li>Codes: <code>{w}</code> <code>{u}</code> <code>{b}</code> <code>{r}</code> <code>{g}</code> colours, <code>{2}</code> generic, <code>{t}</code> tap, <code>{x}</code>, hybrid like <code>{wu}</code>, Phyrexian like <code>{pw}</code>.</li>
<li><code>{i}</code>...<code>{/i}</code> italic, <code>{bold}</code>...<code>{/bold}</code> bold, <code>{flavor}</code> starts flavor text with the bar above it, <code>{-}</code> an em dash, <code>~</code> or <code>{cardname}</code> the card's name.</li>
<li>The <b>(reminder)</b> button adds or removes reminder text for keywords (Flying, Ward, Kicker and about 50 more).</li>
<li><b>Chiseled text</b> makes the name, type line, rules and P/T look carved into the frame, which suits stone frames.</li>
<li><b>Your own fonts:</b> under <b>Fonts</b>, press <b>Import font</b> and pick font files (or a zip of them). Imported fonts stay saved in the app. Then pick a <b>Text box</b> and a <b>Font</b> for it, or use <b>Whole card...</b> to set every box at once. Imported fonts stay on this device and go to your other devices with Sync.</li>
<li>Long rules text shrinks to fit. To change it yourself, use <b>Adjust font size</b>.</li>
<li>Open <b>Text Code / Mana Symbol Code Reference</b> at the bottom of the Text tab for every code.</li></ul>`,
    },
    {
      id: 'art', title: 'Art: add, move and credit', sum: 'Your own pictures, real card art, and positioning',
      body: `<ul><li><b>Choose file</b> uses a picture on this device; <b>Via URL</b> takes a web link; <b>Paste from clipboard</b> uses a copied picture (handy for ChatGPT art).</li>
<li>Type a real card's name under <b>Or enter a card name</b> to use its art.</li>
<li>Drag on the card to move the art; scroll the mouse wheel or pinch to zoom. The X, Y, Scale and Rotation boxes do the same with numbers.</li>
<li><b>Auto Fit Art</b> fills the art window again. <b>Preserve art position</b> keeps it put when you change frames.</li>
<li>Pictures about 1,700 x 1,250 pixels or bigger stay sharp at full size.</li>
<li>In the editor's <b>Library</b> (top bar), a card's ⋮ menu has <b>Replace art</b> to swap art without opening the card.</li></ul>`,
    },
    {
      id: 'frames', title: 'Frames, layers and auto frame', sum: 'How frames are built and how to change them',
      body: `<p>A frame is a stack of layers: a frame image cut by a <b>mask</b> (border, pinline, title bar, rules box...). Real two-colour cards stack several.</p>
<ol><li><b>Automatically update frame</b> picks colours from the mana cost and type line. Leave it on for normal cards.</li>
<li>For something special, pick a <b>Frame group</b> and <b>pack</b>, then <b>Load Frame Version</b>.</li>
<li>Pick a frame image and a mask and press <b>Add Frame to Card</b>. The half buttons add it to one side only, for split colours.</li>
<li>The layer list shows the stack. Drag to reorder; tap a layer for opacity, position and colour.</li></ol>
<p>Once you change layers by hand, auto frame stops for that card so your work is not replaced. Choose Disabled to stop it for all cards.</p>
<p><b>Frame library</b> on Home lists every frame style; star favorites and tap one to start a card with it.</p>`,
    },
    {
      id: 'symbols', title: 'Set symbol, watermark and collector line', sum: 'The details that make a card look real',
      body: `<ul><li><b>Set symbol</b>: type a real set code (like MOM) and a rarity letter (c, u, r, m), or upload your own symbol. Tick "move set symbol instead of art" to drag it on the card.</li>
<li><b>Watermark</b>: a faint emblem behind the rules text. Pick a lore watermark, a set code, or your own picture, a colour for each half and an opacity around 30 to 40.</li>
<li><b>Collector</b>: number, rarity, set code, language, artist and year at the bottom. <b>Save as Default</b> reuses them on new cards. A serial number (001/500) is optional.</li>
<li>Collections can fill all of this in at once: see <b>Sets and collections</b>.</li></ul>`,
    },
    {
      id: 'two-sided', title: 'Two-sided cards', sum: 'Transform and other double-faced cards',
      body: `<p>Quickest start: <b>New</b> (or <b>Templates</b> on Home) &gt; <b>Two-sided cards</b>. There are ready-made transform cards with both faces set up: regular, legendary, <b>borderless legendary</b> (borderless on both sides), borderless creature, borderless enchantment to land, extended art and Nyx enchantment.</p>
<p>To turn a card you already made into one:</p>
<ol><li>In the <b>Frame</b> tab, press <b>Make this card two-sided</b>.</li>
<li>Use <b>Front</b> and <b>Back</b> (above the card) to switch faces. Each face has its own text, art and frame.</li>
<li>The back face has no mana cost, so choose its <b>Frame colour</b> and <b>Colour pips</b> by hand.</li>
<li><b>Transform icon</b> sets the corner symbol (sun and moon, and others). The front shows the back's P/T in grey, like real cards.</li>
<li><b>Frame style</b> changes both faces at once: Regular, Borderless, Extended art, Nyx or Snow.</li>
<li>Save once: both faces are one card in the Library. Exports, print sheets and Tabletop Simulator include both faces (in Tabletop Simulator they are one card you can flip between states).</li></ol>
<p><b>Remove back face</b> turns it back into a normal card.</p>`,
    },
    {
      id: 'library', title: 'Saving, library and backups', sum: 'Where cards are kept and how to share them',
      body: `<ul><li><b>Save</b> (Ctrl+S) keeps the card in your Library. Renaming a card asks whether to keep both.</li>
<li>On a card's ⋮ menu: rename, duplicate, favorite, move to a collection, save as template, export a picture or the card file, delete.</li>
<li>Select several cards (Select button, or long-press a card) to favorite, move, export or delete them together.</li>
<li><b>.sfcard</b> files are editable cards. Send them to a friend, or keep them as backups; <b>Import card</b> opens them.</li>
<li><b>Save as template</b> (Export menu or ⋮) makes a starting point for new cards.</li>
<li>On a PC, cards are files in Documents\\Spellforge\\Library. On a phone they live in the browser's storage, so export .sfcard files now and then as a backup.</li></ul>`,
    },
    {
      id: 'sets', title: 'Sets and collections', sum: 'Group cards, add a set code and symbol, number them',
      body: `<ol><li><b>Sets</b> > <b>New collection</b>: give it a name, a set code (printed on each card) and a set symbol: each card's own, a real set's symbol by code, or your own picture.</li>
<li>Add cards with <b>Add cards</b>, from a card's ⋮ menu, or start a card inside the collection with <b>New card here</b>.</li>
<li><b>Number cards</b> gives every card the set code, symbol in its rarity colour, and collector numbers in set order (white, blue, black, red, green, multicolour, colourless, lands, tokens). Tick "Show the set size" for 001/120 style numbers.</li>
<li>The collection's ⋮ menu edits it, makes print sheets or a Tabletop Simulator deck of the whole set, or exports a zip.</li></ol>`,
    },
    {
      id: 'real-cards', title: 'Real cards and deck lists', sum: 'Import real cards and make proxies with your own art',
      body: `<ul><li>One card: editor <b>Import</b> tab, type its name, pick a printing. Frame, text and art all load; then change what you like.</li>
<li>A whole deck: <b>Create</b> > <b>Deck list to proxies</b>. Paste a list from Arena, Moxfield, Archidekt or MTGO ("4 Lightning Bolt", one per line), name the deck and pick a frame style, then <b>Make cards</b>.</li>
<li>Every card lands in your Library with its real text and art, and the deck keeps the counts. Double-faced cards come in two-sided.</li>
<li>Swap in your own art: in the editor's <b>Library</b>, a card's ⋮ menu has <b>Replace art</b>. Then print or send the deck to Tabletop Simulator with the right number of copies.</li>
<li>"Keep cards I already have" leaves your edited versions alone when you import again.</li></ul>
<p>Looking up cards needs a connection (it uses Scryfall).</p>`,
    },
    {
      id: 'tts', title: 'Tabletop Simulator', sum: 'Get your cards onto the table',
      body: `<ol><li>Editor <b>Export</b> > <b>Tabletop Simulator deck</b> (Ctrl+T), or a collection's or deck's ⋮ menu.</li>
<li>Tap cards to add them; + and - set copies. Pick a card back (the real Magic back, a blank frame back, or your own) and the picture quality.</li>
<li><b>On Windows</b>, choose <b>Send to Tabletop Simulator</b>: the deck appears in TTS under <b>Objects > Saved Objects > Spellforge</b>, every card named. Two-sided cards are one card you flip with the state keys.</li>
<li><b>For multiplayer</b>, your friends cannot see files on your PC. Once the deck is on the table, open <b>Modding > Cloud Manager</b> and use <b>Upload All</b>, or load it with Cloud pictures.</li>
<li><b>A whole deck</b>: on a deck's page press <b>Tabletop Simulator</b>. The commander lands face up, the deck next to it, and the sideboard as its own pile if you tick it (the maybeboard never goes). The zip has every route in one: a Saved Object with a one-click Windows installer, Custom Deck sheets, single card pictures and the plain deck list, with steps for each.</li>
<li><b>Zip file</b> (and on a phone): a zip of deck sheets with step-by-step instructions. In TTS, <b>Objects > Components > Custom > Deck</b>, pick the sheet as Face and the back picture as Back, then type the width, height and number from the instructions.</li></ol>`,
    },
    {
      id: 'print', title: 'Printing proxies', sum: 'Real-size PDF sheets with cut marks',
      body: `<ol><li>Editor <b>Export</b> > <b>Print sheets (PDF)</b> (Ctrl+P), or from a collection or deck.</li>
<li>Pick cards and copies, your paper (Letter or A4) and whether you want cut marks.</li>
<li>Spellforge makes a PDF with 9 real-size cards (63 x 88 mm) per page.</li>
<li>Print at <b>100% / Actual size</b>, never "Fit to page", or the cards come out too small.</li>
<li>Cut along the marks. Sleeving them in front of a real card makes them feel right in hand.</li></ol>`,
    },
    {
      id: 'showcase', title: 'GPT showcase frames (My frames)', sum: 'Use custom frame styles made with ChatGPT',
      body: `<ol><li>Have ChatGPT make frames with the Spellforge showcase frame kit: it explains the exact size (2010 x 2814), the see-through art window and the masks.</li>
<li>In the editor's <b>Frame</b> tab, under <b>My frames</b>, press <b>Import</b> and pick the kit zip (or single frame PNGs).</li>
<li>Tap a style to use it on the card. Text, art and symbols draw on top just like real frames.</li>
<li>The style is saved inside each card, so .sfcard files and exports keep it on any device.</li></ol>
<p>Imported styles also show in <b>Frame library</b> on Home. A style keeps auto frame from replacing it, and still switches the P/T box on and off from the text.</p>`,
    },
    {
      id: 'offline', title: 'Offline use and installing', sum: 'Using Spellforge without a connection',
      body: `<ul><li><b>Windows</b>: Card Conjurer's frames, symbols and fonts are downloaded to your PC once, so the whole editor works offline. Help > Check for Spellforge Updates gets the newest version.</li>
<li><b>Phone</b>: anything you have opened once works offline. In <b>Settings > Offline assets</b>, download a pack ahead of time so all its frames are ready.</li>
<li>Install the phone app from <b>Settings > Install on this phone</b> (or the browser menu, "Add to Home screen") for full screen.</li>
<li>Importing real cards, card art by name and deck lists need a connection.</li></ul>`,
    },
    {
      id: 'sync', title: 'Sync between phone and PC', sum: 'The same cards on every device you connect',
      body: `<p>Sync is optional and off until you connect it. It keeps your cards, collections, decks, templates, My frames styles, imported fonts and favourites the same on your devices, using a <b>private repository in your own GitHub account</b>. Only you can see it, and nobody else's Spellforge is affected.</p>
<ol><li>Open <b>Settings > Sync between devices</b>.</li>
<li>Once, on your first device: press <b>Open GitHub</b> and then <b>Create repository</b> (it is already named spellforge-sync and set to Private).</li>
<li>Press <b>Make a key</b>. Under <b>Repository access</b> pick <b>Only select repositories</b> and choose spellforge-sync, then <b>Generate token</b> and copy it.</li>
<li>Paste the key in Spellforge and press <b>Connect and sync</b>.</li>
<li>On your other device, open the same screen and do steps 3 and 4 again with a new key (skip the repository step).</li></ol>
<ul><li>Sync runs when Spellforge opens, when you come back to Home and every few minutes while Home is open, or press <b>Sync now</b>. It never runs under a card you are editing.</li>
<li>Changed on both devices: the newer one keeps its name and the other is kept as a copy, like "Bolt (Phone copy)".</li>
<li>Deleted on one device: it moves to the trash on the other. If it was edited there meanwhile, the edit wins.</li>
<li>Every sync is a commit in the repository, so older versions are in its history on GitHub.</li>
<li>Keys last a year. When one runs out, Sync says so: make a new key and connect again.</li></ul>`,
    },
    {
      id: 'shortcuts', title: 'Shortcuts and handy tricks', sum: 'Keyboard shortcuts and time savers',
      body: `<ul><li><kbd>Ctrl+N</kbd> new card, <kbd>Ctrl+S</kbd> save, <kbd>Ctrl+Shift+S</kbd> save card file, <kbd>Ctrl+O</kbd> open card file.</li>
<li><kbd>Ctrl+Z</kbd> undo, <kbd>Ctrl+Y</kbd> redo, <kbd>Ctrl+L</kbd> library.</li>
<li><kbd>Ctrl+E</kbd> export PNG, <kbd>Ctrl+Shift+E</kbd> JPEG, <kbd>Ctrl+T</kbd> Tabletop Simulator deck, <kbd>Ctrl+P</kbd> print sheets, <kbd>Ctrl+D</kbd> import deck list.</li>
<li><kbd>Alt</kbd> opens the app menu; <kbd>Esc</kbd> closes Home and dialogs.</li>
<li>On a phone, the Back gesture closes pop-ups first, and each editor tab remembers how far you scrolled.</li>
<li>Tap the open tab again to jump to its top.</li></ul>`,
    },
  ];

  // ------------------------------------------------------------------ prefs
  const PREFS = 'sf-dash-prefs';
  const prefs = () => {
    if (window.SpellforgeStudio?.prefs) return window.SpellforgeStudio.prefs();
    try {
      return JSON.parse(localStorage.getItem(PREFS) || '{}') || {};
    } catch {
      return {};
    }
  };
  const tipsOn = () => !prefs().hideTips;
  function setTipsOn(on) {
    if (window.SpellforgeStudio?.setPref) window.SpellforgeStudio.setPref('hideTips', !on);
    else {
      try {
        localStorage.setItem(PREFS, JSON.stringify({ ...prefs(), hideTips: !on }));
      } catch {}
    }
    applyPref();
  }
  function applyPref() {
    doc.documentElement.classList.toggle('sf-tips-off', !tipsOn());
    if (!tipsOn()) hide();
  }
  // Other windows/tabs (phone Home vs editor) change the same pref.
  window.addEventListener('storage', (e) => e.key === PREFS && applyPref());

  // ------------------------------------------------------------------ styles
  const CSS = `
.sf-tip { position: fixed; z-index: 2147483000; left: 0; top: 0; max-width: min(300px, calc(100vw - 24px)); padding: 10px 12px; border-radius: 10px;
  background: var(--sf-raised-2, #2b2b34); color: var(--sf-text, #f5f5f7); border: 1px solid var(--sf-border, #3c3d46); border-top: 2px solid var(--sf-accent, #d7ab58);
  box-shadow: 0 10px 28px rgba(0,0,0,.5); font: 500 13px/1.45 var(--sf-font, system-ui, sans-serif); text-align: left; letter-spacing: 0; text-transform: none;
  pointer-events: none; opacity: 0; transform: translateY(2px); transition: opacity 120ms ease, transform 120ms ease; white-space: normal; }
.sf-tip.sf-tip-on { opacity: 1; transform: none; }
.sf-tip.sf-tip-live { pointer-events: auto; }
.sf-tip p { margin: 0; }
.sf-tip .sf-tip-more { display: inline-flex; align-items: center; gap: 4px; margin-top: 8px; padding: 6px 0 2px; min-height: 32px; border: 0; background: none;
  color: var(--sf-accent, #d7ab58); font: 700 12.5px/1 var(--sf-font, system-ui, sans-serif); cursor: pointer; }
.sf-tip .sf-tip-more:hover { text-decoration: underline; }
button.sf-help-i.sf-help-i, span.sf-help-i.sf-help-i { position: relative; display: inline-grid; place-items: center; flex: none; width: 17px; height: 17px; margin: 0 0 0 6px; padding: 0; vertical-align: middle;
  border-radius: 50%; border: 1.5px solid currentColor; background: none; color: var(--sf-text-3, #9696a0); opacity: .75;
  font: italic 700 11px/1 Georgia, "Times New Roman", serif !important; cursor: help; -webkit-tap-highlight-color: transparent; text-transform: none; letter-spacing: 0; }
.sf-help-i::after { content: ""; position: absolute; inset: -12px; }
.sf-help-i:hover, .sf-help-i:focus-visible, .sf-help-i[aria-expanded="true"] { color: var(--sf-accent, #d7ab58); opacity: 1; }
.sf-help-i:focus-visible { outline: 2px solid var(--sf-accent, #d7ab58); outline-offset: 2px; }
.sf-help-i-demo { pointer-events: none; opacity: 1; }
html.sf-tips-off .sf-help-i:not(.sf-help-i-demo) { display: none !important; }
html.sf-tip-pressing, html.sf-tip-pressing * { -webkit-user-select: none !important; user-select: none !important; -webkit-touch-callout: none !important; }
.sf-panel-head { position: relative; }
.sf-panel-head .sf-help-i.sf-help-sec { position: absolute; right: 16px; top: 20px; margin: 0; width: 20px; height: 20px; font-size: 12px !important; }

/* The guide (Settings > Help and tutorials, and the editor's pop-up). */
.sf-guide { display: grid; gap: 10px; color: var(--sf-text, #f5f5f7); font-family: var(--sf-font, system-ui, sans-serif); }
.sf-guide-search { display: flex; align-items: center; gap: 8px; height: 46px; padding: 0 14px; border-radius: 12px; background: var(--sf-surface, #202128);
  border: 1px solid var(--sf-border-soft, #2c2d35); }
.sf-guide-search input { flex: 1; min-width: 0; height: 100%; border: 0; background: none; color: inherit; font: inherit; font-size: 16px; outline: none; }
.sf-guide-search svg { width: 18px; height: 18px; fill: none; stroke: var(--sf-text-3, #9696a0); stroke-width: 2; stroke-linecap: round; }
.sf-guide details { border-radius: 14px; background: var(--sf-surface, #202128); border: 1px solid var(--sf-border-soft, #2c2d35); overflow: hidden; }
.sf-guide details[open] { border-color: var(--sf-border, #3c3d46); }
.sf-guide summary { display: flex; align-items: center; gap: 12px; min-height: 60px; padding: 10px 16px; cursor: pointer; list-style: none; }
.sf-guide summary::-webkit-details-marker { display: none; }
.sf-guide summary::after { content: ""; flex: none; width: 8px; height: 8px; margin-left: auto; border-right: 2px solid var(--sf-text-3, #9696a0);
  border-bottom: 2px solid var(--sf-text-3, #9696a0); transform: rotate(45deg); transition: transform 140ms ease; }
.sf-guide details[open] summary::after { transform: rotate(-135deg); }
.sf-guide summary .sf-guide-n { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: var(--sf-accent-soft, #d7ab581f);
  color: var(--sf-accent, #d7ab58); font: 800 13px/1 var(--sf-font-head, system-ui, sans-serif); }
.sf-guide summary b { display: block; font: 700 15px/1.3 var(--sf-font-head, system-ui, sans-serif); }
.sf-guide summary small { display: block; margin-top: 2px; color: var(--sf-text-2, #a1a1aa); font-size: 12.5px; line-height: 1.35; }
.sf-guide-body { padding: 2px 18px 16px 58px; color: var(--sf-text, #f5f5f7); font-size: 14px; line-height: 1.6; }
.sf-guide-body p { margin: 0 0 10px; }
.sf-guide-body h4 { margin: 12px 0 4px; font: 700 13px/1.3 var(--sf-font-head, system-ui, sans-serif); color: var(--sf-accent, #d7ab58); }
.sf-guide-body ol, .sf-guide-body ul { margin: 0 0 8px; padding-left: 20px; }
.sf-guide-body li { margin: 0 0 6px; }
.sf-guide-body li::marker { color: var(--sf-accent, #d7ab58); }
.sf-guide-body b { color: #fff; font-weight: 700; }
.sf-guide-body code, .sf-guide-body kbd { padding: 1px 5px; border-radius: 5px; background: var(--sf-raised-2, #2b2b34); border: 1px solid var(--sf-border-soft, #2c2d35);
  font: 600 12.5px/1.3 ui-monospace, Consolas, monospace; color: var(--sf-text, #f5f5f7); white-space: nowrap; }
.sf-guide-empty { color: var(--sf-text-2, #a1a1aa); padding: 8px 4px; }
@media (max-width: 520px) { .sf-guide-body { padding: 0 14px 14px 16px; } }
.sf-guide-pop.sf-guide-pop { position: fixed; inset: 0; z-index: 2147482000; display: flex; justify-content: center; align-items: stretch; background: rgba(8,8,12,.6); }
.sf-guide-pop-panel { width: min(680px, 100%); height: 100%; min-height: 0; display: flex; flex-direction: column; background: var(--sf-bg, #141419); border-left: 1px solid var(--sf-border-soft, #2c2d35);
  border-right: 1px solid var(--sf-border-soft, #2c2d35); padding-top: env(safe-area-inset-top); }
.sf-guide-pop-head { display: flex; align-items: center; gap: 12px; padding: 14px 16px 10px; }
.sf-guide-pop-head h2 { flex: 1; margin: 0; font: 800 20px/1.2 var(--sf-font-head, system-ui, sans-serif); color: var(--sf-text, #f5f5f7); }
.sf-guide-pop-head button { width: 44px; height: 44px; border-radius: 12px; border: 1px solid var(--sf-border-soft, #2c2d35); background: var(--sf-surface, #202128);
  color: var(--sf-text, #f5f5f7); font-size: 22px; line-height: 1; cursor: pointer; }
.sf-guide-pop-body { flex: 1; overflow-y: auto; overscroll-behavior: contain; padding: 4px 16px calc(24px + env(safe-area-inset-bottom)); }
.sf-guide-pop-body .sf-guide-tipnote { margin: 0 0 12px; color: var(--sf-text-2, #a1a1aa); font-size: 13px; }
`;
  function injectCss() {
    if (doc.getElementById('sf-help-css')) return;
    const st = doc.createElement('style');
    st.id = 'sf-help-css';
    st.textContent = CSS;
    (doc.head || doc.documentElement).append(st);
  }

  // ------------------------------------------------------------------ finding a hint
  const cache = new WeakMap();
  const STOP = /^(BODY|HTML|MAIN)$/;
  function ruleFor(el) {
    if (cache.has(el)) return cache.get(el);
    let hit = null;
    for (const r of RULES) {
      try {
        if (!el.matches(r[0])) continue;
      } catch {
        continue; // a selector this browser does not understand
      }
      if (r[3] && !r[3].test((el.textContent || '').trim())) continue;
      hit = { text: r[1], topic: r[2] || null };
      break;
    }
    cache.set(el, hit);
    return hit;
  }
  /** The nearest element (start or a parent, a few levels up) that has a hint. */
  function find(start) {
    let el = start?.nodeType === 1 ? start : start?.parentElement;
    for (let i = 0; el && i < 6 && !STOP.test(el.tagName); i++, el = el.parentElement) {
      if (el.classList.contains('sf-help-i')) return null; // info buttons handle themselves
      if (el.classList.contains('sf-tip')) return null;
      const r = ruleFor(el);
      if (r) return { el, ...r };
      // Fallback: a title (for example the symbol buttons) is a hint too, so touch gets it.
      const t = el.dataset?.sfTitle || el.getAttribute('title');
      if (t && t.length > 2 && el.matches('button, a, label, [role=button], .sf-sym')) return { el, text: t, topic: null };
    }
    return null;
  }

  // ------------------------------------------------------------------ the bubble
  let tip = null;
  let tipFor = null;
  let hideTimer = 0;
  function bubble() {
    if (!tip) {
      tip = doc.createElement('div');
      tip.className = 'sf-tip';
      tip.id = 'sf-tip';
      tip.setAttribute('role', 'tooltip');
    }
    if (!tip.isConnected) doc.body.append(tip);
    return tip;
  }
  function show(target, text, { topic = null, live = false } = {}) {
    if (!tipsOn() || !target?.isConnected) return;
    clearTimeout(hideTimer);
    const b = bubble();
    b.textContent = '';
    b.append(Object.assign(doc.createElement('p'), { textContent: text }));
    if (live && topic && GUIDE.some((g) => g.id === topic)) {
      const more = doc.createElement('button');
      more.type = 'button';
      more.className = 'sf-tip-more';
      more.textContent = `${GUIDE.find((g) => g.id === topic).title} ›`;
      more.onclick = (e) => {
        e.stopPropagation();
        hide();
        openGuide(topic);
      };
      b.append(more);
    }
    b.classList.toggle('sf-tip-live', live);
    // Our own bubble replaces the browser's: park the title so both don't show.
    if (target.hasAttribute('title')) {
      target.dataset.sfTitle = target.getAttribute('title');
      target.removeAttribute('title');
    }
    if (tipFor && tipFor !== target) tipFor.removeAttribute('aria-describedby');
    tipFor = target;
    if (!target.classList.contains('sf-help-i')) target.setAttribute('aria-describedby', 'sf-tip');
    place(target, b);
    b.classList.add('sf-tip-on');
    if (live) hideTimer = setTimeout(hide, 9000);
  }
  function place(target, b) {
    b.style.left = '0px';
    b.style.top = '0px';
    const r = target.getBoundingClientRect();
    const w = b.offsetWidth;
    const hgt = b.offsetHeight;
    const vw = doc.documentElement.clientWidth;
    const vh = doc.documentElement.clientHeight;
    const gap = 8;
    let top = r.top - hgt - gap;
    if (top < 8) top = r.bottom + gap;
    if (top + hgt > vh - 8) top = Math.max(8, vh - hgt - 8);
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, vw - w - 8));
    b.style.left = `${Math.round(left)}px`;
    b.style.top = `${Math.round(top)}px`;
  }
  function hide() {
    clearTimeout(hideTimer);
    if (tip) tip.classList.remove('sf-tip-on', 'sf-tip-live');
    if (tipFor) {
      tipFor.removeAttribute('aria-describedby');
      if (tipFor.classList.contains('sf-help-i')) tipFor.setAttribute('aria-expanded', 'false');
    }
    tipFor = null;
  }
  const isOpen = () => !!tip?.classList.contains('sf-tip-on');

  // ------------------------------------------------------------------ mouse: hover
  let hoverTimer = 0;
  let hoverEl = null;
  let warmUntil = 0;
  doc.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || !tipsOn()) return;
    if (tip?.classList.contains('sf-tip-live')) return; // a tapped tip stays until dismissed
    const f = find(e.target);
    if (f?.el === hoverEl) return;
    clearTimeout(hoverTimer);
    hoverEl = f?.el || null;
    if (!f) {
      if (isOpen()) warmUntil = Date.now() + 400;
      hide();
      return;
    }
    // Moving straight from one tip to the next shows it at once, like system tooltips.
    const delay = isOpen() || Date.now() < warmUntil ? 60 : 550;
    hoverTimer = setTimeout(() => f.el.matches(':hover') && show(f.el, f.text, { topic: f.topic }), delay);
  }, true);
  doc.addEventListener('pointerleave', () => (clearTimeout(hoverTimer), (hoverEl = null), tip?.classList.contains('sf-tip-live') || hide()));
  const quiet = () => {
    clearTimeout(hoverTimer);
    hoverEl = null;
    if (!tip?.classList.contains('sf-tip-live')) hide();
  };
  doc.addEventListener('wheel', quiet, { passive: true, capture: true });
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      hide();
      e.stopPropagation();
    }
  }, true);

  // ------------------------------------------------------------------ touch: press and hold
  const TYPING = 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=button]), textarea, select, [contenteditable=""], [contenteditable=true], canvas';
  let press = null;
  let swallowUntil = 0;
  doc.addEventListener('pointerdown', (e) => {
    if (tip?.classList.contains('sf-tip-live') && !tip.contains(e.target) && !e.target.closest?.('.sf-help-i')) hide();
    else if (e.pointerType === 'mouse') quiet();
    if (e.pointerType === 'mouse' || !tipsOn() || !e.isPrimary) return;
    if (e.target.closest?.(TYPING)) return; // holding there is for selecting text
    const f = find(e.target);
    if (!f) return;
    doc.documentElement.classList.add('sf-tip-pressing');
    press = {
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      timer: setTimeout(() => {
        press = null;
        swallowUntil = Date.now() + 900;
        try {
          navigator.vibrate?.(8);
        } catch {}
        show(f.el, f.text, { topic: f.topic, live: true });
      }, 480),
    };
  }, true);
  const endPress = () => {
    if (press) clearTimeout(press.timer);
    press = null;
    setTimeout(() => doc.documentElement.classList.remove('sf-tip-pressing'), 0);
  };
  doc.addEventListener('pointermove', (e) => {
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress();
  }, true);
  doc.addEventListener('pointerup', endPress, true);
  doc.addEventListener('pointercancel', endPress, true);
  doc.addEventListener('scroll', (e) => {
    endPress();
    if (isOpen() && !tip.contains(e.target)) hide();
  }, true);
  // After a hold shows a tip, the finger lifting must not also press the button, and the
  // browser's own long-press menu (or the Library's select mode) must not open.
  const swallow = (e) => {
    if (Date.now() < swallowUntil && !tip?.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'click') swallowUntil = 0;
    }
  };
  doc.addEventListener('click', swallow, true);
  doc.addEventListener('contextmenu', swallow, true);
  window.addEventListener('resize', () => isOpen() && hide());

  // ------------------------------------------------------------------ info buttons
  function infoButton(text, topic, label = 'What is this?') {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'sf-help-i';
    b.textContent = 'i';
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-expanded', 'false');
    b.dataset.tip = text;
    if (topic) b.dataset.topic = topic;
    return b;
  }
  doc.addEventListener('click', (e) => {
    const b = e.target.closest?.('.sf-help-i');
    if (!b || b.classList.contains('sf-help-i-demo')) return;
    e.preventDefault();
    e.stopPropagation(); // captions can be buttons (collapsible) or labels
    if (tipFor === b && isOpen()) return void hide();
    const text = typeof b._tip === 'function' ? b._tip() : b.dataset.tip;
    const topic = typeof b._topic === 'function' ? b._topic() : b.dataset.topic;
    show(b, text, { topic, live: true });
    b.setAttribute('aria-expanded', 'true');
  }, true);

  function captionFor(text) {
    for (const [re, hint, topic] of CAPTIONS) if (re.test(text)) return { hint, topic };
    return null;
  }
  function scan() {
    scanQueued = false;
    if (!doc.body) return;
    for (const c of doc.querySelectorAll(CAPTION_SEL)) {
      if (c.querySelector(':scope > .sf-help-i') || c.classList.contains('collapsible')) continue;
      const m = captionFor((c.textContent || '').trim());
      if (m) c.append(infoButton(m.hint, m.topic));
    }
    // Dashboard page titles explain their screen.
    for (const h1 of doc.querySelectorAll('.sf-d-pagehead h1')) {
      if (h1.querySelector('.sf-help-i')) continue;
      const route = h1.closest('[data-route]')?.dataset.route;
      const s = SCREENS[route];
      if (s) h1.append(infoButton(s[0], s[1], 'About this screen'));
    }
    // Editor: one button in the panel header explains the open tab.
    const head = doc.querySelector('.sf-panel-head');
    if (head && !head.querySelector('.sf-help-sec')) {
      const b = infoButton('', null, 'About this tab');
      b.classList.add('sf-help-sec');
      const cur = () => doc.querySelector('.sf-rail-btn.active');
      b._tip = () => ruleFor(cur() || head)?.text || 'Options for this part of the card.';
      b._topic = () => ruleFor(cur() || head)?.topic || 'first-card';
      head.append(b);
    }
    // Editor: Help in the Export menu.
    const menu = doc.querySelector('.sf-top .sf-menu');
    if (menu && !menu.querySelector('.sf-help-menu-item')) {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'sf-menu-item sf-help-menu-item';
      item.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 0 1 4.9.7c0 1.7-2.5 2.2-2.5 3.6M12 17h.01"/></svg><span>Help and tutorials<small>How every part of Spellforge works.</small></span>';
      item.onclick = () => {
        menu.hidden = true;
        openGuide();
      };
      menu.append(item);
    }
  }
  let scanQueued = false;
  const queueScan = () => {
    if (scanQueued) return;
    scanQueued = true;
    setTimeout(scan, 150);
  };

  // ------------------------------------------------------------------ guide rendering
  const SEARCH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>';
  /** The guide as DOM: a search box and one expandable entry per topic. */
  function guideEl(open = null) {
    injectCss();
    const wrap = doc.createElement('div');
    wrap.className = 'sf-guide';
    const search = doc.createElement('label');
    search.className = 'sf-guide-search';
    search.innerHTML = `${SEARCH_SVG}<input type="search" placeholder="Search the guide" aria-label="Search the guide" autocomplete="off">`;
    wrap.append(search);
    const items = GUIDE.map((g, i) => {
      const d = doc.createElement('details');
      d.id = `sf-guide-${g.id}`;
      d.innerHTML = `<summary><span class="sf-guide-n">${i + 1}</span><span><b></b><small></small></span></summary><div class="sf-guide-body">${g.body}</div>`;
      d.querySelector('summary b').textContent = g.title;
      d.querySelector('summary small').textContent = g.sum;
      if (g.id === open) d.open = true;
      wrap.append(d);
      return { d, text: `${g.title} ${g.sum} ${d.querySelector('.sf-guide-body').textContent}`.toLowerCase() };
    });
    const none = Object.assign(doc.createElement('p'), { className: 'sf-guide-empty', textContent: 'Nothing in the guide matches. Try a single word, like "print" or "art".', hidden: true });
    wrap.append(none);
    const input = search.querySelector('input');
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      let n = 0;
      for (const it of items) {
        const hit = !q || q.split(/\s+/).every((w) => it.text.includes(w));
        it.d.hidden = !hit;
        if (hit) n++;
        if (q && hit && n <= 2) it.d.open = true;
      }
      none.hidden = n > 0;
    });
    if (open) requestAnimationFrame(() => wrap.querySelector(`#sf-guide-${open}`)?.scrollIntoView({ block: 'start' }));
    return wrap;
  }

  // ------------------------------------------------------------------ opening the guide
  let dashGo = null;
  function openGuide(topic = null) {
    hide();
    // Inside the dashboard (phone Home, or the PC's Home layer): its Help screen.
    const inDash = doc.querySelector('.sf-dash');
    if (dashGo && inDash && (!doc.getElementById('sf-home') || !doc.getElementById('sf-home').hidden)) return dashGo('help', topic);
    // PC editor: open Home on the Help screen.
    if (dashGo && window.spellforgeHome?.show) {
      window.spellforgeHome.show();
      return dashGo('help', topic);
    }
    // Phone editor: a full-screen pop-up (the Back gesture closes it, like other pop-ups).
    popup(topic);
  }
  function popup(topic) {
    injectCss();
    doc.querySelector('.sf-guide-pop')?.remove();
    const pop = doc.createElement('div');
    pop.className = 'sf-guide-pop sf-picker'; // .sf-picker: the editor's Back handling closes it
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-modal', 'true');
    pop.setAttribute('aria-label', 'Help and tutorials');
    pop.innerHTML = '<div class="sf-guide-pop-panel"><div class="sf-guide-pop-head"><h2>Help and tutorials</h2><button type="button" aria-label="Close">×</button></div><div class="sf-guide-pop-body"><p class="sf-guide-tipnote"></p></div></div>';
    pop.querySelector('.sf-guide-tipnote').textContent = matchMedia('(hover: hover)').matches
      ? 'Rest the mouse on any option to see what it does.'
      : 'Press and hold any button or option to see what it does, or tap an i beside a heading.';
    pop.querySelector('.sf-guide-pop-body').append(guideEl(topic));
    const close = () => pop.remove();
    pop.querySelector('.sf-guide-pop-head button').onclick = close;
    pop.addEventListener('click', (e) => e.target === pop && close());
    pop.addEventListener('keydown', (e) => e.key === 'Escape' && (e.stopPropagation(), close()));
    doc.body.append(pop);
    pop.querySelector('.sf-guide-pop-head button').focus({ preventScroll: true });
  }

  // ------------------------------------------------------------------ dashboard screen
  let attached = false;
  function attachDash() {
    if (attached || !window.SpellforgeDash?.screens) return;
    attached = true;
    window.SpellforgeDash.screens((ctx) => {
      const { h, svg, header, go, screens } = ctx;
      dashGo = (name, arg) => go(name, arg || null);
      const switchRow = () => {
        const t = h('input', { type: 'checkbox', class: 'sf-d-switch', role: 'switch', 'aria-label': 'Show help tips' });
        t.checked = tipsOn();
        t.onchange = () => setTipsOn(t.checked);
        const l = h('label', { class: 'sf-d-setrow' });
        l.innerHTML = `${svg('info')}<span class="sf-d-setrow-t"><b>Show help tips</b><small></small></span>`;
        l.querySelector('small').textContent = matchMedia('(hover: hover)').matches ? 'Rest the mouse on an option to see what it does' : 'Press and hold an option, or tap an i, to see what it does';
        l.append(t);
        return l;
      };
      const settings = screens.settings;
      screens.settings = (...a) => {
        const page = settings(...a);
        const row = h('button', { type: 'button', class: 'sf-d-setrow', onclick: () => go('help') });
        row.innerHTML = `${svg('info')}<span class="sf-d-setrow-t"><b>Help and tutorials</b><small>How every feature works: cards, two-sided, sets, Tabletop Simulator, printing, showcase frames</small></span>${svg('chevron', 'sf-d-chev')}`;
        const group = h('section', { class: 'sf-d-group' }, h('h2', { class: 'sf-d-group-h', text: 'Help' }), h('div', { class: 'sf-d-group-b' }, row, switchRow()));
        const head = page.querySelector('.sf-d-pagehead');
        if (head) head.after(group);
        else page.prepend(group);
        return page;
      };
      return {
        help: (topic) => {
          const page = h('div', { class: 'sf-d-page sf-help-page' });
          page.append(header('Help and tutorials', { back: true, sub: 'How every part of Spellforge works' }));
          page.append(h('section', { class: 'sf-d-group' }, h('div', { class: 'sf-d-group-b' }, switchRow())));
          page.append(guideEl(topic));
          return page;
        },
      };
    });
  }

  // ------------------------------------------------------------------ start
  window.SpellforgeHelp = { attachDash, openGuide, show, hide, find, guide: GUIDE, rules: RULES };
  injectCss();
  applyPref();
  attachDash(); // the phone Home loads this after dash.js; the PC's Home calls attachDash itself
  const start = () => {
    queueScan();
    new MutationObserver(queueScan).observe(doc.body, { childList: true, subtree: true });
  };
  if (doc.body) start();
  else doc.addEventListener('DOMContentLoaded', start, { once: true });
})();
