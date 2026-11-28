require('dotenv').config();
const express = require('express');
const path = require('path');
const cors = require('cors');

const paymentRoutes = require('./routes/payments');
const webhookRoutes = require('./routes/webhooks');

const app = express();
const port = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

app.use('/api/payments', paymentRoutes);
app.use('/api/webhooks', webhookRoutes);

app.get('/health', (req, res) => {
  res.json({ ok: true });
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

const server = app.listen(port, () => {
  console.log(`Servidor rodando em http://localhost:${port}`);
});

server.on('error', (error) => {
  console.error(`Erro ao iniciar o servidor na porta ${port}:`, error.message);
  process.exitCode = 1;
});

// Mantem uma referencia forte ao servidor para evitar que o processo encerre
// logo apos a inicializacao em ambientes que coletam handles nao referenciados.
module.exports = server;
