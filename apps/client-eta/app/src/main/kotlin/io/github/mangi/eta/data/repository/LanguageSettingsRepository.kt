package io.github.mangi.eta.data.repository

import android.app.LocaleConfig
import android.app.LocaleManager
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.LocaleList
import androidx.annotation.RequiresApi
import io.github.mangi.eta.R
import java.util.Locale
import org.xmlpull.v1.XmlPullParser

class LanguageSettingsRepository(context: Context) {
    private val application = context.applicationContext ?: context

    val supportedLocales: List<Locale> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        PlatformLocales.supported(application)
    } else {
        application.resources.getXml(R.xml.locales_config).use { parser ->
            buildList {
                while (parser.next() != XmlPullParser.END_DOCUMENT) {
                    if (parser.eventType == XmlPullParser.START_TAG && parser.name == "locale") {
                        parser.getAttributeValue("http://schemas.android.com/apk/res/android", "name")
                            ?.let { add(Locale.forLanguageTag(it)) }
                    }
                }
            }
        }
    }

    fun selectedLocale(): Locale? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        PlatformLocales.selected(application)
    } else {
        legacyLocale(application)
    }

    fun selectLocale(locale: Locale?) {
        require(locale == null || locale in supportedLocales)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PlatformLocales.select(application, locale)
        } else {
            legacyPreferences(application).edit().putString(LOCALE_TAG, locale?.toLanguageTag()).apply()
        }
    }

    companion object {
        private const val LOCALE_TAG = "locale_tag"

        private fun legacyPreferences(context: Context) =
            context.getSharedPreferences("eta_app_language", Context.MODE_PRIVATE)

        private fun legacyLocale(context: Context): Locale? =
            legacyPreferences(context).getString(LOCALE_TAG, null)?.let(Locale::forLanguageTag)

        internal fun localizedContext(context: Context): Context {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return context
            val locale = legacyLocale(context) ?: return context
            val systemLocales = context.resources.configuration.locales
            val locales = (listOf(locale) + List(systemLocales.size()) { systemLocales[it] }).distinct()
            return context.createConfigurationContext(Configuration().apply {
                setLocales(LocaleList(*locales.toTypedArray()))
            })
        }
    }

    @RequiresApi(Build.VERSION_CODES.TIRAMISU)
    private object PlatformLocales {
        fun supported(context: Context): List<Locale> = requireNotNull(LocaleConfig(context).supportedLocales)
            .let { locales -> List(locales.size()) { locales[it] } }

        fun selected(context: Context): Locale? = manager(context).applicationLocales
            .takeIf { !it.isEmpty }
            ?.get(0)

        fun select(context: Context, locale: Locale?) {
            val manager = manager(context)
            val locales = if (locale == null) LocaleList.getEmptyLocaleList() else LocaleList(locale)
            if (manager.applicationLocales != locales) {
                manager.applicationLocales = locales
            }
        }

        private fun manager(context: Context) = requireNotNull(context.getSystemService(LocaleManager::class.java))
    }
}
