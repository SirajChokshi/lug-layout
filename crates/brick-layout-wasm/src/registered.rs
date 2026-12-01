use brick_layout::LayoutPlugin;

pub fn plugins() -> Vec<Box<dyn LayoutPlugin>> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use brick_layout::LayoutPlugins;

    #[test]
    fn registers_each_plugin_id_once() {
        assert!(LayoutPlugins::new(super::plugins()).is_ok());
    }
}
