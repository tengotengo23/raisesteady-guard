package api

// Parent report strings for the science lesson "Which cup cools faster?" (P2-416). The lesson runs offline in the
// new-tab page; with the learning coach on, the agent keeps only the daily counts per skill (store/tutor.go).
func init() {
	for k, v := range coolStrs {
		strs[k] = v
	}
}

var coolStrs = map[string]map[string]string{
	"skill_cooling": {
		"en": "Science: which cup cools faster",
		"ka": "მეცნიერება: რომელი ჭიქა გაცივდება უფრო სწრაფად",
		"ru": "Физика: какая чашка остынет быстрее",
	},
	"learned_cooling": {
		"en": "Solved alone, first try: read a table of temperatures and worked out how much a cup cooled and which cup cooled faster.",
		"ka": "დამოუკიდებლად, პირველივე ცდაზე: ტემპერატურების ცხრილით გაარკვია, რამდენით გაცივდა ჭიქა და რომელი ჭიქა გაცივდა უფრო სწრაფად.",
		"ru": "Решено самостоятельно с первой попытки: по таблице температур определено, на сколько градусов остыла чашка и какая из двух остыла быстрее.",
	},
	"practised_cooling": {
		"en": "Practised with help: comparing two cups from a table of temperatures. Not yet solved alone on a first try.",
		"ka": "ივარჯიშა დახმარებით: ორი ჭიქის შედარება ტემპერატურების ცხრილით. დამოუკიდებლად, პირველივე ცდაზე ჯერ არ ამოუხსნია.",
		"ru": "Тренировка с подсказками: сравнение двух чашек по таблице температур. Самостоятельно с первой попытки пока не решено.",
	},
	"dinner_cooling": {
		"en": "A question for dinner: why does a lid help soup stay warm? What else at home keeps food warm or cold?",
		"ka": "კითხვა ვახშმისთვის: რატომ რჩება სუპი თავსახურით უფრო დიდხანს თბილი? სახლში კიდევ რა ინახავს საჭმელს თბილად ან ცივად?",
		"ru": "Вопрос за ужином: почему под крышкой суп дольше остаётся тёплым? Что ещё дома помогает еде оставаться тёплой или холодной?",
	},
}
