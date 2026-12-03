use std::borrow::Cow;
use std::fmt;

use brick_plugin::PluginId;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

pub const CORE: PluginId = PluginId::new("core");

pub const MAX_NAME_BYTES: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Code {
    namespace: Cow<'static, str>,
    name: Cow<'static, str>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CodeError {
    NoSeparator(String),
    Namespace(String),
    Name(String),
}

impl fmt::Display for CodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CodeError::NoSeparator(text) => {
                write!(f, "code {text:?} isn't written namespace:name")
            }
            CodeError::Namespace(text) => write!(
                f,
                "code namespace {text:?} isn't a plugin id: 1 to 32 bytes, a lowercase letter, then lowercase letters, digits and '-'"
            ),
            CodeError::Name(text) => write!(
                f,
                "code name {text:?} isn't 1 to 64 bytes: a lowercase letter, then lowercase letters, digits and '-'"
            ),
        }
    }
}

impl std::error::Error for CodeError {}

impl Code {
    pub const fn new(namespace: PluginId, name: &'static str) -> Code {
        assert!(
            Code::is_name(name),
            "a code name is 1 to 64 bytes: a lowercase letter, then lowercase letters, digits and '-'"
        );
        Code {
            namespace: Cow::Borrowed(namespace.as_str()),
            name: Cow::Borrowed(name),
        }
    }

    pub fn parse(text: &str) -> Result<Code, CodeError> {
        let (namespace, name) = text
            .split_once(':')
            .ok_or_else(|| CodeError::NoSeparator(text.to_string()))?;
        if !PluginId::is_valid(namespace) {
            return Err(CodeError::Namespace(namespace.to_string()));
        }
        if !Code::is_name(name) {
            return Err(CodeError::Name(name.to_string()));
        }
        Ok(Code {
            namespace: Cow::Owned(namespace.to_string()),
            name: Cow::Owned(name.to_string()),
        })
    }

    pub const fn is_name(name: &str) -> bool {
        let bytes = name.as_bytes();
        if bytes.is_empty() || bytes.len() > MAX_NAME_BYTES || !bytes[0].is_ascii_lowercase() {
            return false;
        }
        let mut at = 1;
        while at < bytes.len() {
            let byte = bytes[at];
            if !(byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-') {
                return false;
            }
            at += 1;
        }
        true
    }

    pub fn namespace(&self) -> &str {
        &self.namespace
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn is_core(&self) -> bool {
        self.namespace == CORE.as_str()
    }

    pub fn belongs_to(&self, plugin: PluginId) -> bool {
        self.namespace == plugin.as_str()
    }
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.namespace, self.name)
    }
}

impl Serialize for Code {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Code {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Code, D::Error> {
        let text = Cow::<'de, str>::deserialize(deserializer)?;
        Code::parse(&text).map_err(serde::de::Error::custom)
    }
}
