package local.spellforge.app;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/** Routes Card Conjurer paths to {@link CcStore}; everything else goes to Capacitor as usual. */
public class SpellforgeWebViewClient extends BridgeWebViewClient {

    private final CcStore store;

    public SpellforgeWebViewClient(Bridge bridge, CcStore store) {
        super(bridge);
        this.store = store;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        WebResourceResponse res = store.intercept(request);
        return res != null ? res : super.shouldInterceptRequest(view, request);
    }
}
