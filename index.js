const axios = require('axios');
const cheerio = require('cheerio');
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  EmbedBuilder,
  PermissionFlagsBits
} = require('discord.js');

require('dotenv').config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages
  ]
});

let alertChannelId = null;
let lastKnownNewestCode = null;

const DEXERTO_URL = 'https://www.dexerto.com/gaming/raid-shadow-legends-promo-codes-free-silver-xp-boosts-1773448/';

// ────────────────────────────────────────────────
//  Scrape function – returns { timeLimited, newPlayer, lastUpdated }
async function scrapeDexerto() {
  try {
    const { data } = await axios.get(DEXERTO_URL, { timeout: 12000 });
    const $ = cheerio.load(data);

    let timeLimited = [];
    let newPlayer = [];
    let lastUpdated = 'Unknown';

    // Try to detect last updated date
    $('p, h2, h3, strong').each((_, el) => {
      const text = $(el).text().toLowerCase();
      if (text.includes('updated') || text.includes('as of') || text.includes('last updated')) {
        lastUpdated = $(el).text().trim().replace(/updated|as of/gi, '').trim() || lastUpdated;
      }
    });

    // Find tables and classify them
    $('table').each((_, table) => {
      const heading = $(table).prevAll('h2, h3, h4, strong, p').first().text().toLowerCase();

      const isTimeLimited = /time.?limited|active.*code|limited.*time/i.test(heading);
      const isNewPlayer = /new.*player|permanent|long.?term|all.*player/i.test(heading);

      if (!isTimeLimited && !isNewPlayer) return;

      $(table).find('tr').each((_, row) => {
        const cells = $(row).find('td, th');
        if (cells.length < 2) return;

        let code = $(cells[0]).text().trim().toUpperCase();
        let reward = $(cells[1]).text().trim();

        // Clean up common junk
        code = code.replace(/\s+/g, '').replace(/[[\]()]/g, '');
        if (!/^[A-Z0-9]{4,20}$/.test(code)) return;

        const entry = { code, reward: reward || 'Reward not listed' };

        if (isTimeLimited) timeLimited.push(entry);
        else if (isNewPlayer) newPlayer.push(entry);
      });
    });

    return { timeLimited, newPlayer, lastUpdated };
  } catch (err) {
    console.error('Scrape failed:', err.message);
    return { timeLimited: [], newPlayer: [], lastUpdated: 'Error' };
  }
}

// ────────────────────────────────────────────────
// Background checker (new time-limited code → alert)
async function checkForNewCode() {
  const { timeLimited } = await scrapeDexerto();

  if (timeLimited.length === 0 || !alertChannelId) return;

  const newest = timeLimited[0]?.code;

  if (!lastKnownNewestCode) {
    lastKnownNewestCode = newest;
    console.log(`First run – tracking newest code: ${newest}`);
    return;
  }

  if (newest && newest !== lastKnownNewestCode) {
    console.log(`New code detected: ${newest} (was ${lastKnownNewestCode})`);
    lastKnownNewestCode = newest;

    try {
      const channel = await client.channels.fetch(alertChannelId);
      if (channel?.isTextBased() && channel.permissionsFor(client.user).has(PermissionFlagsBits.SendMessages)) {
        await channel.send({
          content: `🔥 **NEW RAID: Shadow Legends Promo Code!**\n` +
                   `**${newest}**\n` +
                   `→ Full list & rewards: <${DEXERTO_URL}>`
        });
      }
    } catch (err) {
      console.error('Cannot send alert:', err.message);
    }
  }
}

// ────────────────────────────────────────────────
// Register global slash commands
const commands = [
  new SlashCommandBuilder()
    .setName('setchannel')
    .setDescription('Set this channel to receive promo code alerts'),
  new SlashCommandBuilder()
    .setName('testalert')
    .setDescription('Send a test alert to the set channel'),
  new SlashCommandBuilder()
    .setName('listcodes')
    .setDescription('Show current active RAID promo codes')
].map(cmd => cmd.toJSON());

(async () => {
  try {
    const rest = new REST({ version: '10' }).setToken(process.env.BOT_TOKEN);
    console.log('Registering global application commands...');
    await rest.put(
      Routes.applicationCommands(process.env.CLIENT_ID),
      { body: commands }
    );
    console.log('Global slash commands registered');
  } catch (err) {
    console.error('Command registration failed:', err);
  }
})();

// ────────────────────────────────────────────────
// Bot ready
client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}  •  ${new Date().toUTCString()}`);

  // Run check immediately + every 5 minutes
  checkForNewCode();
  setInterval(checkForNewCode, 5 * 60 * 1000);
});

// ────────────────────────────────────────────────
// Slash command handler
client.on('interactionCreate', async interaction => {
  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === 'setchannel') {
      alertChannelId = interaction.channelId;
      await interaction.reply({
        content: '✅ Promo code alerts will now be sent to this channel.',
        ephemeral: true
      });
    }

    else if (interaction.commandName === 'testalert') {
      if (!alertChannelId) {
        return interaction.reply({ content: 'No alert channel set. Use /setchannel first.', ephemeral: true });
      }
      const channel = await client.channels.fetch(alertChannelId);
      await channel.send('🔔 **Test alert** – bot is alive and watching Dexerto.');
      await interaction.reply({ content: 'Test message sent.', ephemeral: true });
    }

    else if (interaction.commandName === 'listcodes') {
      await interaction.deferReply();

      const { timeLimited, newPlayer, lastUpdated } = await scrapeDexerto();

      const embed = new EmbedBuilder()
        .setColor(0xE67E22)
        .setTitle('RAID: Shadow Legends Promo Codes')
        .setURL(DEXERTO_URL)
        .setDescription(`Last checked / updated: **${lastUpdated}**\nSource: Dexerto`)
        .setTimestamp()
        .setFooter({ text: 'Codes expire quickly – redeem soon!' });

      if (timeLimited.length > 0) {
        embed.addFields({
          name: '🕒 Time-Limited Codes',
          value: timeLimited.map(c => `**${c.code}**  →  ${c.reward}`).join('\n'),
          inline: false
        });
      } else {
        embed.addFields({ name: '🕒 Time-Limited Codes', value: 'None found right now', inline: false });
      }

      if (newPlayer.length > 0) {
        embed.addFields({
          name: '🟢 Permanent / New Player Codes',
          value: newPlayer.slice(0, 12).map(c => `**${c.code}**  →  ${c.reward}`).join('\n') +
                 (newPlayer.length > 12 ? `\n... +${newPlayer.length - 12} more` : ''),
          inline: false
        });
      }

      await interaction.editReply({ embeds: [embed] });
    }

  } catch (err) {
    console.error('Command error:', err);
    const msg = { content: 'Something went wrong – check bot logs.', ephemeral: true };
    if (interaction.deferred) await interaction.editReply(msg);
    else if (!interaction.replied) await interaction.reply(msg);
  }
});

client.login(process.env.BOT_TOKEN);