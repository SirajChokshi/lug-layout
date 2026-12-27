# brick-signals

The railway signals plugin, behind `lug-engine`'s `signals` feature. A model placed beside a track can be set to stop or go. The plugin finds the nearest track beside each model from the model's bounds and the track's centreline. A red signal stops trains approaching it from either direction on that track, and a green signal lets them continue.

The core motion engine in `brick-rolling` only asks registered `MotionPlugin`s how far a train may travel. Ejecting this plugin leaves trains, stations and automatic running as they are.
