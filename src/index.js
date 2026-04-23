const express = require('express');
const path = require('path');
const apiRoutes = require('./routes/api');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../public')));

app.use('/api', apiRoutes);

// Catch-all: serve the SPA
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

app.listen(PORT, () => {
  console.log(`WeebSight running on http://localhost:${PORT}`);
  if (process.env.NODE_ENV !== 'production') {
    console.log('  Debug endpoints available:');
    console.log(`  GET /api/debug/series/:id`);
    console.log(`  GET /api/debug/chapter/:id`);
  }
});
