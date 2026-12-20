package news

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// Use the public index, which omits queued posts. No HTML is rendered or cached.
const maxIndex = 256 << 10

var (
	collection = regexp.MustCompile("(?is)<script\\b[^>]*\\btype\\s*=\\s*['\"]application/ld\\+json['\"][^>]*>(.*?)</script\\s*>")
	postSlug   = regexp.MustCompile("^[a-z0-9][a-z0-9-]{0,139}$")
)

type blogCache struct {
	articles       []Item
	fetched, tried time.Time
	busy           bool
}

func blogURL(lang string) string {
	if lang == "ka" || lang == "ru" {
		return "https://raisesteady.com/" + lang + "/blogs"
	}
	return "https://raisesteady.com/blogs"
}

func parsePosts(body []byte, lang, today string) ([]Item, error) {
	if len(body) > maxIndex || !utf8.Valid(body) {
		return nil, errors.New("blog: invalid index")
	}
	base := blogURL(lang) + "/"
	for _, tag := range collection.FindAllSubmatch(body, -1) {
		var list struct {
			Type  string `json:"@type"`
			Parts []struct {
				Type                         string `json:"@type"`
				URL, Headline, DatePublished string
			} `json:"hasPart"`
		}
		if json.Unmarshal(tag[1], &list) != nil || list.Type != "CollectionPage" || list.Parts == nil {
			continue
		}
		items := []Item{}
		seen := make(map[string]bool)
		for _, p := range list.Parts {
			slug, ok := strings.CutPrefix(p.URL, base)
			if p.Type != "BlogPosting" || !ok || !postSlug.MatchString(slug) || seen[slug] ||
				!validDate(p.DatePublished) || p.DatePublished > today ||
				!plain(p.Headline, 180, false) || strings.ContainsAny(p.Headline, "<>") {
				continue
			}
			seen[slug] = true
			sum := sha256.Sum256([]byte(slug))
			items = append(items, Item{ID: fmt.Sprintf("post-%x", sum[:12]), Date: p.DatePublished, Link: p.URL,
				Title: map[string]string{lang: p.Headline}})
		}
		sort.SliceStable(items, func(i, j int) bool { return items[i].Date > items[j].Date })
		if len(items) > MaxItems {
			items = items[:MaxItems]
		}
		if len(items) == 0 && len(list.Parts) != 0 {
			continue
		}
		return items, nil
	}
	return nil, errors.New("blog: no public collection")
}

// Blog is invoked only from the unlocked parent panel when news is enabled.
// Bound the first read. A concurrent page can still use the previous result.
func (r *Reader) Blog(lang string) []Item {
	if lang != "ru" && lang != "ka" {
		lang = "en"
	}
	r.mu.Lock()
	if r.blog == nil {
		r.blog = make(map[string]*blogCache)
	}
	c := r.blog[lang]
	if c == nil {
		c = &blogCache{}
		r.blog[lang] = c
	}
	now := r.now()
	fresh := func(t time.Time, d time.Duration) bool { return !t.IsZero() && !now.Before(t) && now.Sub(t) < d }
	if c.busy || fresh(c.fetched, TTL) || fresh(c.tried, retry) {
		defer r.mu.Unlock()
		return append([]Item(nil), c.articles...)
	}
	c.busy, c.tried = true, now
	r.mu.Unlock()
	posts, err := r.readBlog(lang, now.Format("2006-01-02"))
	r.mu.Lock()
	defer r.mu.Unlock()
	c.busy = false
	if err == nil {
		c.articles, c.fetched = posts, now
	}
	return append([]Item(nil), c.articles...)
}

func (r *Reader) readBlog(lang, today string) ([]Item, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, blogURL(lang), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "RaiseSteady-Guard")
	req.Header.Set("Accept", "text/html")
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ContentLength > maxIndex {
		return nil, errors.New("blog: unavailable")
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxIndex+1))
	if err != nil {
		return nil, err
	}
	return parsePosts(body, lang, today)
}
