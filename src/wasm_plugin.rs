use super::configuration::Configuration;
use super::configuration::resolve_config;

use dprint_core::configuration::ConfigKeyMap;
use dprint_core::configuration::GlobalConfiguration;
use dprint_core::generate_plugin_code;
use dprint_core::plugins::CheckConfigUpdatesMessage;
use dprint_core::plugins::ConfigChange;
use dprint_core::plugins::FileEncoding;
use dprint_core::plugins::FileMatchingInfo;
use dprint_core::plugins::FormatError as CoreFormatError;
use dprint_core::plugins::FormatResult;
use dprint_core::plugins::PluginInfo;
use dprint_core::plugins::PluginResolveConfigurationResult;
use dprint_core::plugins::SyncFormatRequest;
use dprint_core::plugins::SyncHostFormatRequest;
use dprint_core::plugins::SyncPluginHandler;
use dprint_core::plugins::decode_file_bytes;

#[derive(Default)]
struct TidyPluginHandler {
  // reuses tidy's buffers from one file to the next
  formatter: tidy::Formatter,
}

impl SyncPluginHandler<Configuration> for TidyPluginHandler {
  fn resolve_config(
    &mut self,
    config: ConfigKeyMap,
    global_config: &GlobalConfiguration,
  ) -> PluginResolveConfigurationResult<Configuration> {
    let result = resolve_config(config, global_config);
    PluginResolveConfigurationResult {
      file_matching: FileMatchingInfo {
        file_extensions: super::file_extensions(&result.config),
        file_names: super::file_names(&result.config),
        additive: false,
      },
      config: result.config,
      diagnostics: result.diagnostics,
    }
  }

  fn check_config_updates(&self, _message: CheckConfigUpdatesMessage) -> Result<Vec<ConfigChange>, CoreFormatError> {
    Ok(Vec::new())
  }

  fn plugin_info(&mut self) -> PluginInfo {
    let version = env!("CARGO_PKG_VERSION").to_string();
    PluginInfo {
      name: env!("CARGO_PKG_NAME").to_string(),
      version: version.clone(),
      config_key: "tidy".to_string(),
      help_url: "https://dprint.dev/plugins/tidy".to_string(),
      config_schema_url: format!(
        "https://plugins.dprint.dev/dprint/dprint-plugin-tidy/{}/schema.json",
        version
      ),
      update_url: Some("https://plugins.dprint.dev/dprint/dprint-plugin-tidy/latest.json".to_string()),
      supports_range_formatting: false,
      skip_stable_format: false,
    }
  }

  fn license_text(&mut self) -> String {
    std::str::from_utf8(include_bytes!("../LICENSE")).unwrap().into()
  }

  fn format(
    &mut self,
    request: SyncFormatRequest<Configuration>,
    _format_with_host: impl FnMut(SyncHostFormatRequest) -> FormatResult,
  ) -> FormatResult {
    if request.range.is_some() {
      return Ok(None); // tidy doesn't format ranges
    }

    let (text, encoding) = decode_file_bytes(request.file_bytes)?;
    let maybe_text =
      super::format_text::format_text_with_formatter(&mut self.formatter, request.file_path, &text, request.config)
        .map_err(CoreFormatError::new)?;
    if encoding == FileEncoding::Utf8Bom {
      // formatting removes a UTF-8 byte order mark, so the file changes even when the
      // text is already formatted
      return Ok(Some(FileEncoding::Utf8.encode(maybe_text.unwrap_or(text))));
    }
    Ok(maybe_text.map(|t| encoding.encode(t)))
  }
}

generate_plugin_code!(TidyPluginHandler, TidyPluginHandler::default());
