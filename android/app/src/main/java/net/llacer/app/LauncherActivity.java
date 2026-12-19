package net.llacer.app;

import android.content.pm.ActivityInfo;
import android.os.Build;
import android.os.Bundle;

/** Opens llacer in Chrome, full screen once the site's assetlinks.json names this app. */
public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Setting an orientation crashes Android 8.0 and below (the translucent theme); see Bubblewrap #496.
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }
}
