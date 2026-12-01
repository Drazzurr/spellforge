package local.spellforge.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * Spellforge for Android: a Capacitor shell around Card Conjurer.
 *
 * Card Conjurer's files are not bundled (they are not ours to redistribute).
 * {@link CcStore} fetches each file from Card Conjurer's GitHub the first time
 * the page asks for it and keeps it on the phone, so anything used once works
 * offline afterwards. {@link SpellforgeNative} gives the shared Spellforge
 * bridge script its storage, export and share functions.
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        CcStore store = new CcStore(this);
        CardLibrary library = new CardLibrary(getExternalFilesDir(null) != null ? getExternalFilesDir(null) : getFilesDir());
        SpellforgeNative nativeApi = new SpellforgeNative(this, store, library);
        getBridge().setWebViewClient(new SpellforgeWebViewClient(getBridge(), store));
        getBridge().getWebView().addJavascriptInterface(nativeApi, "SpellforgeNative");
        // The launcher page loaded before the interface existed; reload so it can see it.
        getBridge().getWebView().post(() -> getBridge().getWebView().reload());
    }
}
