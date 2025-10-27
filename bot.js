require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');



const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ]
});

const polls = new Map();

client.once('ready', () => {
  console.log(`Bot ist bereit! Eingeloggt als ${client.user.tag}`);
  registerCommands();
});

async function registerCommands() {
  const commands = [
    {
      name: 'umfrage',
      description: 'Erstellt eine neue Umfrage',
      options: [
        {
          name: 'frage',
          type: 3,
          description: 'Die Umfragefrage',
          required: true
        },
        {
          name: 'optionen',
          type: 3,
          description: 'Optionen getrennt durch Semikolon (z.B. "Option 1;Option 2;Option 3")',
          required: true
        },
        {
          name: 'dauer',
          type: 4,
          description: 'Dauer in Minuten',
          required: true
        }
      ]
    },
    {
      name: 'umfrage-ergebnis',
      description: 'Zeigt detaillierte Umfrage-Ergebnisse (nur für Admins)',
      options: [
        {
          name: 'message-id',
          type: 3,
          description: 'Die Message-ID der Umfrage (Rechtsklick auf Umfrage → Nachrichten-ID kopieren)',
          required: true
        }
      ]
    }
  ];

  try {
    await client.application.commands.set(commands);
    console.log('✅ Slash Commands registriert!');
  } catch (error) {
    console.error('❌ Fehler beim Registrieren der Commands:', error);
  }
}

client.on('interactionCreate', async (interaction) => {
  if (interaction.isChatInputCommand()) {
    await handleCommand(interaction);
  } else if (interaction.isButton()) {
    await handleButton(interaction);
  }
});

async function handleCommand(interaction) {
  if (interaction.commandName === 'umfrage') {
    const question = interaction.options.getString('frage', true);
    const optionsStr = interaction.options.getString('optionen', true);
    const duration = interaction.options.getInteger('dauer', true);

    const options = optionsStr.split(';').map(opt => opt.trim()).filter(opt => opt.length > 0);

    if (options.length < 2) {
      await interaction.reply({ content: 'Du benötigst mindestens 2 Optionen!', ephemeral: true });
      return;
    }

    if (options.length > 10) {
      await interaction.reply({ content: 'Maximal 10 Optionen erlaubt!', ephemeral: true });
      return;
    }

    await createPoll(interaction, question, options, duration);
  } 
  else if (interaction.commandName === 'umfrage-ergebnis') {
    await showPollResults(interaction);
  }
}

async function createPoll(interaction, question, options, duration) {
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle('📊 ' + question)
    .setDescription(buildPollDescription(options, new Map(options.map((_, idx) => [idx.toString(), []]))))
    .setFooter({ text: `Umfrage endet in ${duration} Minuten` })
    .setTimestamp(Date.now() + duration * 60 * 1000);

  const rows = [];
  let currentRow = new ActionRowBuilder();
  
  options.forEach((option, idx) => {
    if (idx > 0 && idx % 5 === 0) {
      rows.push(currentRow);
      currentRow = new ActionRowBuilder();
    }
    
    currentRow.addComponents(
      new ButtonBuilder()
        .setCustomId(`vote_${idx}`)
        .setLabel(`${idx + 1}`)
        .setStyle(ButtonStyle.Primary)
    );
  });
  
  // Entfernen-Button hinzufügen
  const removeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('remove_vote')
      .setLabel('❌ Stimme entfernen')
      .setStyle(ButtonStyle.Danger)
  );
  
  rows.push(currentRow);
  rows.push(removeRow);

  const message = await interaction.reply({ embeds: [embed], components: rows, fetchReply: true });

  const pollId = message.id;
  const poll = {
    question: question,
    options: options,
    votes: new Map(options.map((_, idx) => [idx.toString(), []])), // Array von User-IDs
    userVotes: new Map(), // userId -> optionIndex
    channelId: interaction.channelId,
    messageId: pollId,
    duration: duration,
    createdAt: Date.now(),
    reminded: false
  };

  polls.set(pollId, poll);

  // Erinnerung 1 Stunde vor Ende
  const reminderTime = Math.max(duration - 60, 0.5);
  setTimeout(() => sendReminder(pollId), reminderTime * 60 * 1000);

  // Umfrage beenden
  setTimeout(() => endPoll(pollId), duration * 60 * 1000);
}

function buildPollDescription(options, votes) {
  let description = '';
  
  options.forEach((opt, idx) => {
    const voters = votes.get(idx.toString()) || [];
    const voterCount = voters.length;
    
    description += `**${idx + 1}.** ${opt} - ${voterCount} Stimmen\n`;
    
    if (voters.length > 0) {
      const voterMentions = voters.map(userId => `<@${userId}>`).join(', ');
      description += `└ ${voterMentions}\n`;
    }
    description += '\n';
  });
  
  return description;
}

async function handleButton(interaction) {
  const pollId = interaction.message.id;
  const poll = polls.get(pollId);

  if (!poll) {
    await interaction.reply({ content: 'Diese Umfrage ist nicht mehr aktiv.', ephemeral: true });
    return;
  }

  const userId = interaction.user.id;

  // Stimme entfernen
  if (interaction.customId === 'remove_vote') {
    const currentVote = poll.userVotes.get(userId);
    
    if (!currentVote) {
      await interaction.reply({ content: 'Du hast noch nicht abgestimmt!', ephemeral: true });
      return;
    }
    
    // Entferne User aus der Option
    const voters = poll.votes.get(currentVote);
    const index = voters.indexOf(userId);
    if (index > -1) {
      voters.splice(index, 1);
    }
    
    poll.userVotes.delete(userId);
    
    await updatePollMessage(poll);
    await interaction.reply({ content: 'Deine Stimme wurde entfernt!', ephemeral: true });
    return;
  }

  // Neue Stimme abgeben
  const voteIdx = interaction.customId.split('_')[1];
  const currentVote = poll.userVotes.get(userId);

  // Wenn User bereits für diese Option gestimmt hat
  if (currentVote === voteIdx) {
    await interaction.reply({ content: 'Du hast bereits für diese Option gestimmt!', ephemeral: true });
    return;
  }

  // Wenn User bereits für eine andere Option gestimmt hat, alte Stimme entfernen
  if (currentVote) {
    const oldVoters = poll.votes.get(currentVote);
    const index = oldVoters.indexOf(userId);
    if (index > -1) {
      oldVoters.splice(index, 1);
    }
  }

  // Neue Stimme hinzufügen
  const voters = poll.votes.get(voteIdx);
  voters.push(userId);
  poll.userVotes.set(userId, voteIdx);

  await updatePollMessage(poll);
  await interaction.reply({ 
    content: currentVote 
      ? `Du hast deine Stimme zu **${poll.options[parseInt(voteIdx)]}** geändert!` 
      : `Du hast für **${poll.options[parseInt(voteIdx)]}** gestimmt!`, 
    ephemeral: true 
  });
}

async function updatePollMessage(poll) {
  const channel = client.channels.cache.get(poll.channelId);
  if (!channel) return;

  const message = await channel.messages.fetch(poll.messageId);
  const totalVotes = poll.userVotes.size;

  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle('📊 ' + poll.question)
    .setDescription(buildPollDescription(poll.options, poll.votes))
    .setFooter({ text: `${totalVotes} ${totalVotes === 1 ? 'Person hat' : 'Personen haben'} abgestimmt` });

  await message.edit({ embeds: [embed] });
}

async function sendReminder(pollId) {
  const poll = polls.get(pollId);
  if (!poll || poll.reminded) return;

  poll.reminded = true;

  const channel = client.channels.cache.get(poll.channelId);
  if (!channel) return;

  const message = await channel.messages.fetch(poll.messageId);
  const guildMembers = await message.guild.members.fetch();
  
  if (!guildMembers) return;

  const nonVoters = guildMembers.filter(member => 
    !member.user.bot && !poll.userVotes.has(member.id)
  );

  if (nonVoters.size > 0) {
    const mentions = nonVoters.map(member => `<@${member.id}>`).join(' ');
    await channel.send(`⏰ **Letzte Chance!** Die Umfrage endet in einer Stunde!\n${mentions}`);
  }
}

async function showPollResults(interaction) {
  // Prüfung auf Admin-Rechten
  if (!interaction.member.permissions.has('Administrator')) {
    await interaction.reply({ 
      content: '❌ Nur Administratoren können detaillierte Umfrage-Ergebnisse sehen!', 
      ephemeral: true 
    });
    return;
  }

  const messageId = interaction.options.getString('message-id', true);
  const poll = polls.get(messageId);

  if (!poll) {
    await interaction.reply({ 
      content: '❌ Keine aktive Umfrage mit dieser Message-ID gefunden!\n\n**Tipp:** Rechtsklick auf die Umfrage → "Nachrichten-ID kopieren"', 
      ephemeral: true 
    });
    return;
  }

  const totalVotes = poll.userVotes.size;
  
  let description = `**Umfrage:** ${poll.question}\n\n`;
  description += `**Status:** Läuft noch (endet <t:${Math.floor((poll.createdAt + poll.duration * 60 * 1000) / 1000)}:R>)\n\n`;
  description += `**Detaillierte Ergebnisse:**\n\n`;

  poll.options.forEach((opt, idx) => {
    const voters = poll.votes.get(idx.toString()) || [];
    const voterCount = voters.length;
    const percentage = totalVotes > 0 ? ((voterCount / totalVotes) * 100).toFixed(1) : '0.0';
    
    description += `**${idx + 1}. ${opt}**\n`;
    description += `└ ${voterCount} Stimmen (${percentage}%)\n`;
    
    if (voters.length > 0) {
      const voterMentions = voters.map(userId => `<@${userId}>`).join(', ');
      description += `└ Gewählt von: ${voterMentions}\n`;
    } else {
      description += `└ Noch keine Stimmen\n`;
    }
    description += '\n';
  });

  // Zeigt wer NICHT abgestimmt hat
  const channel = client.channels.cache.get(poll.channelId);
  if (channel) {
    const message = await channel.messages.fetch(poll.messageId);
    const guildMembers = await message.guild.members.fetch();
    
    const nonVoters = guildMembers.filter(member => 
      !member.user.bot && !poll.userVotes.has(member.id)
    );

    if (nonVoters.size > 0) {
      description += `**Noch nicht abgestimmt (${nonVoters.size}):**\n`;
      const nonVoterList = nonVoters.map(member => `<@${member.id}>`).join(', ');
      description += nonVoterList;
    }
  }

  const embed = new EmbedBuilder()
    .setColor(0xFEE75C)
    .setTitle('📊 Admin: Umfrage-Ergebnis')
    .setDescription(description)
    .setFooter({ text: `Gesamt: ${totalVotes} ${totalVotes === 1 ? 'Stimme' : 'Stimmen'}` })
    .setTimestamp();

  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function endPoll(pollId) {
  const poll = polls.get(pollId);
  if (!poll) return;

  const channel = client.channels.cache.get(poll.channelId);
  if (!channel) return;

  const message = await channel.messages.fetch(poll.messageId);
  
  const totalVotes = poll.userVotes.size;
  
  // Finde Gewinner (Option mit den meisten Stimmen)
  let maxVotes = 0;
  let winnerIdx = '0';
  
  poll.votes.forEach((voters, idx) => {
    if (voters.length > maxVotes) {
      maxVotes = voters.length;
      winnerIdx = idx;
    }
  });

  let description = '**Endergebnis:**\n\n';
  
  poll.options.forEach((opt, idx) => {
    const voters = poll.votes.get(idx.toString()) || [];
    const voterCount = voters.length;
    const percentage = totalVotes > 0 ? ((voterCount / totalVotes) * 100).toFixed(1) : '0.0';
    const isWinner = idx.toString() === winnerIdx && voterCount > 0;
    
    description += `${isWinner ? '👑 ' : ''}**${idx + 1}.** ${opt} - ${voterCount} Stimmen (${percentage}%)\n`;
    
    if (voters.length > 0) {
      const voterMentions = voters.map(userId => `<@${userId}>`).join(', ');
      description += `└ ${voterMentions}\n`;
    }
    description += '\n';
  });

  const embed = new EmbedBuilder()
    .setColor(0x57F287)
    .setTitle('✅ ' + poll.question + ' (Beendet)')
    .setDescription(description)
    .setFooter({ text: `Gesamt: ${totalVotes} ${totalVotes === 1 ? 'Stimme' : 'Stimmen'}` });

  await message.edit({ embeds: [embed], components: [] });
  
  if (totalVotes > 0) {
    await channel.send(`🏁 Die Umfrage ist beendet! Gewinner: **${poll.options[parseInt(winnerIdx)]}**`);
  } else {
    await channel.send(`🏁 Die Umfrage ist beendet! Es gab keine Stimmen.`);
  }

  polls.delete(pollId);
}

// Bot TOKEN
const TOKEN = 'process.env.DISCORD_TOKEN';
client.login(TOKEN);