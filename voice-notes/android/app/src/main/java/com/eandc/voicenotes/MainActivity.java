package com.eandc.voicenotes;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SoundSettingsPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
