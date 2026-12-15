const mongoose = require('mongoose');

let _connecting = null;

module.exports = async function connectDB() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is not set');
  if (mongoose.connection.readyState >= 1) return;
  // deduplicate concurrent connection attempts (serverless cold starts)
  if (!_connecting) {
    _connecting = mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 10,
    }).then(() => { console.log('MongoDB connected'); _connecting = null; })
      .catch((e) => { _connecting = null; throw e; });
  }
  await _connecting;
};
